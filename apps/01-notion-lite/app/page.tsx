import Workspace from "./workspace";

// A server component with no hooks of its own. Keeping the interactive
// workspace in its own file means this route stays a thin shell.
export default function Home() {
  return <Workspace />;
}
