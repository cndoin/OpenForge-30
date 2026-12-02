import Client from "./client";

// Server shell; every tool result is client state, and every parse runs server-side.
export default function Home() {
  return <Client />;
}