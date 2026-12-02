import Board from "./board";

// Server shell; all interactivity lives in Board, which is a client
// component because a kanban board is inherently stateful.
export default function Home() {
  return <Board />;
}
