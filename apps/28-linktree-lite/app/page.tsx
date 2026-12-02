import Client from "./client";

// Server shell; the builder is client state, the public page is a separate HTML route.
export default function Home() {
  return <Client />;
}