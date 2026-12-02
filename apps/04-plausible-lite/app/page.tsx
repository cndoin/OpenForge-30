import Dashboard from "./dashboard";

// Server shell; the dashboard polls and mutates, so it is a client component.
export default function Home() {
  return <Dashboard />;
}
