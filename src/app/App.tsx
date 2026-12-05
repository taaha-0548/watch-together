import { useEffect } from "react";
import { parseRoute } from "./route";
import { Home } from "./Home";
import { RoomPage } from "../room/RoomPage";
import { Brand } from "../ui/Logo";

export function App() {
  const route = parseRoute(location.pathname);
  useEffect(() => {
    if (route.kind === "invalid-room") document.title = "Invalid room link · Watch Together";
  }, [route.kind]);
  if (route.kind === "room") return <RoomPage roomId={route.roomId} />;
  if (route.kind === "invalid-room") {
    return (
      <div className="min-h-full">
        <header className="flex h-14 items-center border-b border-line px-4">
          <Brand />
        </header>
        <main className="mx-auto max-w-md px-4 py-16 text-center">
          <h1 className="text-2xl font-semibold">That link doesn’t look right</h1>
          <p className="mt-2 text-muted">Check that you copied the whole room link, or start a new room.</p>
          <a className="mt-6 inline-block rounded-md bg-signal px-5 py-2.5 font-medium text-on-signal" href="/">
            Create a room
          </a>
        </main>
      </div>
    );
  }
  return <Home />;
}
