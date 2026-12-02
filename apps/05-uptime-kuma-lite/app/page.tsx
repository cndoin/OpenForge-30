import Client from "./client";

// Server shell; the monitor list polls and mutates, so the UI is a client component.
export default function Home() {
  return <Client />;
}
