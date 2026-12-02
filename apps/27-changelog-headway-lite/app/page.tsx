import Client from "./client";

// Server shell; the admin UI is client state, the public feed is a separate API route.
export default function Home() {
  return <Client />;
}