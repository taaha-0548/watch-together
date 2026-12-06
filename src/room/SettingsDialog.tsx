import { useRef, useState } from "react";
import { useRoom } from "./store";
import type { RoomSession } from "./session";
import { Icon } from "../ui/icons";

/** Room settings (spec section 6). Only the owner sees the button; the server enforces it regardless. */
export function SettingsDialog({ session, pillClass }: { session: RoomSession; pillClass: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const settings = useRoom((s) => s.settings);
  const room = useRoom((s) => s.room);
  const [pass, setPass] = useState("");
  const [confirmClose, setConfirmClose] = useState(false);
  const sel = "min-h-10 w-full rounded-md border border-line bg-bg px-3 text-sm pointer-coarse:text-base"; // 16 px on touch: iOS zooms the page on smaller text
  return (
    <>
      <button className={pillClass} onClick={() => ref.current?.showModal()}>
        <Icon name="settings" size={18} />
        <span className="sr-only sm:not-sr-only land:sr-only">Settings</span>
      </button>
      <dialog ref={ref} aria-labelledby="settings-title" className="m-auto max-h-[calc(100dvh-2rem)] w-[min(26rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-5 text-fg backdrop:bg-black/60">
        <div className="flex items-center justify-between">
          <h2 id="settings-title" className="text-lg font-semibold">
            Room settings
          </h2>
          <button className="grid h-10 w-10 place-items-center rounded-md hover:bg-hover" aria-label="Close settings" onClick={() => ref.current?.close()}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <div className="mt-4 space-y-4">
          <label className="block text-sm">
            <span className="text-muted">Who can control playback and the queue</span>
            <select className={`${sel} mt-1`} value={settings.control} onChange={(e) => session.updateSettings({ control: e.target.value as "everyone" | "owner" })}>
              <option value="everyone">Everyone</option>
              <option value="owner">Only me (the owner)</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-muted">Who can add to the queue</span>
            <select className={`${sel} mt-1`} value={settings.queueAdd} onChange={(e) => session.updateSettings({ queueAdd: e.target.value as "everyone" | "owner" })}>
              <option value="everyone">Everyone</option>
              <option value="owner">Only me (the owner)</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-muted">How the queue picks what plays next</span>
            <select className={`${sel} mt-1`} value={settings.queueMode} onChange={(e) => session.updateSettings({ queueMode: e.target.value as "manual" | "vote" })}>
              <option value="manual">In the order added</option>
              <option value="vote">Most votes first</option>
            </select>
          </label>
          <label className="flex min-h-10 items-center gap-3 text-sm">
            <input type="checkbox" checked={settings.waitForEveryone} onChange={(e) => session.updateSettings({ waitForEveryone: e.target.checked })} />
            Pause for everyone while someone is loading or buffering
          </label>
          <label className="flex min-h-10 items-center gap-3 text-sm">
            <input type="checkbox" checked={settings.autoAdvance} onChange={(e) => session.updateSettings({ autoAdvance: e.target.checked })} />
            Play the next queued video when one ends
          </label>
          <div className="border-t border-line pt-4">
            <p className="text-sm font-medium">Who can join</p>
            <label className="mt-2 flex min-h-10 items-center gap-3 text-sm">
              <input type="checkbox" checked={room.locked} onChange={(e) => session.lockRoom(e.target.checked)} />
              Lock the room: nobody new can join (people already here can reconnect)
            </label>
            <form
              className="mt-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (pass.trim()) {
                  session.setPasscode(pass.trim());
                  setPass("");
                }
              }}
            >
              <label htmlFor="settings-pass" className="text-sm text-muted">
                {room.passcode ? "Change the passcode" : "Set a passcode"}
              </label>
              <div className="mt-1 flex gap-2">
                <input
                  id="settings-pass"
                  type="password"
                  autoComplete="new-password"
                  maxLength={64}
                  className={`${sel} min-w-0 flex-1`}
                  value={pass}
                  onChange={(e) => setPass(e.target.value)}
                />
                <button className="min-h-10 rounded-md border border-line px-4 text-sm font-medium hover:bg-hover disabled:opacity-40" disabled={!pass.trim()}>
                  Save
                </button>
              </div>
              <p className="mt-1 text-xs text-muted">People who are here now stay in. Everyone else needs the new passcode.</p>
            </form>
            {room.passcode && (
              <button type="button" className="mt-2 min-h-10 rounded-md border border-line px-4 text-sm font-medium hover:bg-hover" onClick={() => session.setPasscode(null)}>
                Remove the passcode
              </button>
            )}
          </div>
          <div className="border-t border-line pt-4">
            <p className="text-sm font-medium">Close the room</p>
            <p className="mt-1 text-xs text-muted">Ends the room for everyone and erases its chat, queue and video. This can’t be undone.</p>
            {confirmClose ? (
              <div className="mt-2 flex gap-2">
                <button type="button" className="min-h-10 rounded-md bg-danger px-4 text-sm font-medium text-white" onClick={() => session.closeRoom()}>
                  Yes, close and erase
                </button>
                <button type="button" className="min-h-10 rounded-md border border-line px-4 text-sm font-medium hover:bg-hover" onClick={() => setConfirmClose(false)}>
                  Keep the room
                </button>
              </div>
            ) : (
              <button type="button" className="mt-2 min-h-10 rounded-md border border-danger/60 px-4 text-sm font-medium text-danger hover:bg-danger/10" onClick={() => setConfirmClose(true)}>
                Close room…
              </button>
            )}
          </div>
        </div>
      </dialog>
    </>
  );
}
