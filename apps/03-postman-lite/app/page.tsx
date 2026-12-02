import Client from "./client";

// Server shell. The whole API client is interactive state, so it lives in a
// client component and this route stays trivially static.
export default function Home() {
  return <Client />;
}
