import { lazy, StrictMode, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Link, Navigate, RouterProvider, useNavigate, useParams } from "react-router";
import type { Board } from "../core/model.ts";
import { api, boardPath, send } from "./api.ts";
import { Button } from "@/components/base/buttons/button";
import { RiAddLine } from "@remixicon/react";
import { BoardPage } from "./Board.tsx";
import { CardPage } from "./CardPage.tsx";
import "@/styles/globals.css";
import "./styles.css";

function BoardsPage() {
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [title, setTitle] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const navigate = useNavigate();
  useEffect(() => { void api<{ boards: Board[] }>("/boards").then((data) => setBoards(data.boards)); }, []);
  if (!boards) return <main className="page-message"><p>Loading…</p></main>;
  if (boards.length === 1 && !window.location.search.includes("all")) return <Navigate to={boardPath(boards[0]!.id)} replace />;
  return (
    <main className="boards-page">
      <h1>Boards</h1>
      <ul className="boards-list">
        {boards.map((board) => <li key={board.id}><Link to={boardPath(board.id)}>{board.title}</Link></li>)}
      </ul>
      <form className="boards-new" onSubmit={async (event) => {
        event.preventDefault();
        try {
          const { board } = await send<{ board: Board }>("/boards", "POST", { title });
          navigate(boardPath(board.id));
        } catch (failure) {
          setProblem(failure instanceof Error ? failure.message : String(failure));
        }
      }}>
        <input value={title} placeholder="New board" aria-label="New board title" onChange={(event) => setTitle(event.target.value)} />
        <Button type="submit" size="small" leadingIcon={RiAddLine} disabled={!title.trim()}>Create</Button>
      </form>
      {problem ? <p className="board-problem" role="alert">{problem}</p> : null}
    </main>
  );
}

function BoardRoute() {
  const { board } = useParams();
  return <BoardPage key={board} boardId={board!} />;
}

// Swipeview brings its animation library; the board does not load it.
const Swipeview = lazy(() => import("./Swipeview.tsx").then((module) => ({ default: module.Swipeview })));

function SwipeviewRoute() {
  const { board } = useParams();
  return <Suspense fallback={<main className="page-message"><p>Loading the review…</p></main>}><Swipeview key={board} boardId={board!} /></Suspense>;
}

function CardRoute() {
  const { board, card } = useParams();
  return <CardPage key={`${board}/${card}`} boardId={board!} cardId={card!} />;
}

const router = createBrowserRouter([
  { path: "/", element: <BoardsPage /> },
  { path: "/b/:board", element: <BoardRoute /> },
  { path: "/b/:board/swipeview", element: <SwipeviewRoute /> },
  { path: "/b/:board/c/:card", element: <CardRoute /> },
  { path: "*", element: <main className="page-message"><p>Nothing here.</p><Link to="/">All boards</Link></main> },
]);

createRoot(document.getElementById("root")!).render(<StrictMode><RouterProvider router={router} /></StrictMode>);
