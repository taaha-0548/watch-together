import { exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { CLOSE, PROTOCOL_VERSION } from "../../shared/protocol";
import { metadata } from "../../worker/metadata";
import { ORIGIN, connect, createRoom, sleep } from "./helpers";

const send = (c: { ws: WebSocket | null }, msg: object) => c.ws!.send(JSON.stringify(msg));
const hello = (name: string, extra: object = {}) => ({ type: "hello", v: PROTOCOL_VERSION, name, clientId: `client-${name}-12345`, ...extra });

/** Close code AND reason: the reason is the typed explanation (CONN-09). */
async function tryJoin(roomId: string, name: string, extra: object = {}) {
  const c = await connect(roomId);
  const closed = new Promise<{ code: number; reason: string }>((resolve) => c.ws!.addEventListener("close", (e) => resolve({ code: e.code, reason: e.reason })));
  send(c, hello(name, extra));
  const outcome = await Promise.race([c.nextOf("welcome").then((w) => ({ welcome: w })), closed.then((x) => ({ closed: x }))]);
  return { c, ...outcome };
}

async function createWithPasscode(passcode: string) {
  const res = await exports.default.fetch(`${ORIGIN}/api/rooms`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Secret", passcode }) });
  return (await res.json()) as { roomId: string; ownerToken: string };
}
const asOwner = async (room: { roomId: string; ownerToken: string }) => {
  const r = await tryJoin(room.roomId, "Owner", { ownerToken: room.ownerToken });
  if (!("welcome" in r)) throw new Error("owner refused");
  return r.c;
};

describe("passcode, lock and kick", () => {
  beforeEach(() => {
    metadata.fetchMeta = async () => null;
  });

  it("[CONN-09] a room with a passcode refuses a missing or wrong one with a typed reason, and nothing about the room", async () => {
    const room = await createWithPasscode("open sesame");
    const none = await tryJoin(room.roomId, "Ann");
    expect(none).toHaveProperty("closed", { code: CLOSE.unauthorized, reason: "passcode-required" });
    const wrong = await tryJoin(room.roomId, "Ann", { passcode: "nope" });
    expect(wrong).toHaveProperty("closed", { code: CLOSE.unauthorized, reason: "wrong-passcode" });
    for (const r of [none, wrong]) expect(r.c.drain().map((m) => m.type).filter((t) => t === "welcome" || t === "members" || t === "chat.msg")).toEqual([]);
    const ok = await tryJoin(room.roomId, "Ann", { passcode: "open sesame" });
    expect(ok).toHaveProperty("welcome");
  });

  it("[CONN-09] the join gate says a passcode is needed and shows nobody's name", async () => {
    const room = await createWithPasscode("pw");
    await tryJoin(room.roomId, "Ann", { passcode: "pw" });
    const res = await exports.default.fetch(`${ORIGIN}/api/rooms/${room.roomId}/preview`);
    expect(await res.json()).toEqual({ roomName: "Secret", passcodeRequired: true, locked: false, members: [] });
  });

  it("[CONN-09] ten wrong guesses in a minute throttle the room, even for the right passcode", async () => {
    const room = await createWithPasscode("pw");
    for (let i = 0; i < 10; i++) await tryJoin(room.roomId, `G${i}`, { passcode: `bad${i}` });
    const r = await tryJoin(room.roomId, "Ann", { passcode: "pw" });
    expect(r).toHaveProperty("closed", { code: CLOSE.unauthorized, reason: "throttled" });
    const owner = await tryJoin(room.roomId, "Owner", { ownerToken: room.ownerToken });
    expect(owner).toHaveProperty("welcome"); // the owner is never locked out
  });

  it("[CONN-09] a refused join never replaces the real member's connection", async () => {
    const room = await createWithPasscode("pw");
    const real = await tryJoin(room.roomId, "Ann", { passcode: "pw" });
    if (!("welcome" in real)) throw new Error("setup");
    const bad = await tryJoin(room.roomId, "Ann", { passcode: "wrong" }); // same clientId, wrong passcode
    expect(bad).toHaveProperty("closed");
    await sleep(80);
    expect(real.c.ws!.readyState).toBe(WebSocket.OPEN);
  });

  it("[ROOM-06] a locked room refuses newcomers, lets members who were in come back, and lets the owner in; unlocking reopens it", async () => {
    const { body } = await createRoom();
    const owner = await asOwner(body);
    const ann = await tryJoin(body.roomId, "Ann");
    if (!("welcome" in ann)) throw new Error("setup");
    send(owner, { type: "room.lock", locked: true });
    expect((await ann.c.nextOf("roomFlags")).room.locked).toBe(true);
    const cy = await tryJoin(body.roomId, "Cy");
    expect(cy).toHaveProperty("closed", { code: CLOSE.unauthorized, reason: "locked" });
    ann.c.ws!.close(1000); // Ann's connection drops and she comes back with the same browser
    await sleep(60);
    expect(await tryJoin(body.roomId, "Ann")).toHaveProperty("welcome");
    send(owner, { type: "room.lock", locked: false });
    await sleep(60);
    expect(await tryJoin(body.roomId, "Cy")).toHaveProperty("welcome");
  });

  it("[PERM-07] changing the passcode keeps whoever is here able to rejoin; everyone else needs the new one", async () => {
    const room = await createWithPasscode("old");
    const owner = await asOwner(room);
    const bo = await tryJoin(room.roomId, "Bo", { passcode: "old" });
    if (!("welcome" in bo)) throw new Error("setup");
    send(owner, { type: "room.setPasscode", passcode: "new" });
    expect((await bo.c.nextOf("roomFlags")).room.passcode).toBe(true);
    bo.c.ws!.close(1000);
    await sleep(60);
    expect(await tryJoin(room.roomId, "Bo", { passcode: "old" })).toHaveProperty("welcome"); // grandfathered, drop-and-rejoin
    expect(await tryJoin(room.roomId, "Cy", { passcode: "old" })).toHaveProperty("closed", { code: CLOSE.unauthorized, reason: "wrong-passcode" });
    expect(await tryJoin(room.roomId, "Cy", { passcode: "new" })).toHaveProperty("welcome");
  });

  it("[PERM-07] the owner can remove the passcode", async () => {
    const room = await createWithPasscode("pw");
    const owner = await asOwner(room);
    send(owner, { type: "room.setPasscode", passcode: null });
    expect((await owner.nextOf("roomFlags")).room.passcode).toBe(false);
    expect(await tryJoin(room.roomId, "Cy")).toHaveProperty("welcome");
  });

  it("[PERM-02] a member cannot lock the room, change the passcode, or remove anyone", async () => {
    const { body } = await createRoom();
    const bo = await tryJoin(body.roomId, "Bo");
    if (!("welcome" in bo)) throw new Error("setup");
    for (const msg of [{ type: "room.lock", locked: true }, { type: "room.setPasscode", passcode: "x" }, { type: "kick", userId: bo.welcome.userId }]) {
      send(bo.c, msg);
      expect((await bo.c.nextOf("error")).code).toBe("forbidden");
    }
  });

  it("[CONN-10] the owner removes a member: their socket closes with reason kicked, everyone else sees the shorter list and a line", async () => {
    const { body } = await createRoom();
    const owner = await asOwner(body);
    const bo = await tryJoin(body.roomId, "Bo");
    if (!("welcome" in bo)) throw new Error("setup");
    const closed = new Promise<{ code: number; reason: string }>((resolve) => bo.c.ws!.addEventListener("close", (e) => resolve({ code: e.code, reason: e.reason })));
    owner.drain();
    send(owner, { type: "kick", userId: bo.welcome.userId });
    expect(await closed).toEqual({ code: CLOSE.kicked, reason: "kicked" });
    let names: string[] = [];
    for (let i = 0; i < 5 && !(names.length === 1 && names[0] === "Owner"); i++) names = (await owner.nextOf("members")).members.map((m) => m.name); // skip Bo's earlier join broadcast
    expect(names).toEqual(["Owner"]);
    expect((await owner.nextOf("system")).text).toBe("Bo was removed by Owner");
  });
});
