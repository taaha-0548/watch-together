import { parseRoute } from "./route";
import { Home } from "./Home";
import { RoomPage } from "../room/RoomPage";

export function App() {
  const route = parseRoute(location.pathname);
  if (route.kind === "room") return <RoomPage roomId={route.roomId} />;
  if (route.kind === "invalid-room") {
    return (
      <main className="mx-auto max-w-md p-6">
        <h1 className="text-xl font-semibold">Invalid link</h1>
        <p className="mt-2 text-sm opacity-70">That room link doesn’t look right.</p>
        <a className="mt-4 inline-block rounded bg-indigo-600 px-4 py-2" href="/">
          Create room
        </a>
      </main>
    );
  }
  return <Home />;
}
