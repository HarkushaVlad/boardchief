import { lazy, StrictMode, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider, useNavigate, useParams } from "react-router";
import type { Board } from "../core/model.ts";
import { api, boardPath, send } from "./api.ts";
import { applyTheme, THEME_STORAGE_KEY, ThemeToggle } from "@/components/application/theme/theme-toggle";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Toaster } from "@/components/base/toast/toast";
import { DirectionProvider } from "@/components/foundations/direction/direction";
import { RiAddLine } from "@remixicon/react";
import { PageMessage, reportProblem, RouteButton } from "./ui.tsx";
import { BoardPage } from "./Board.tsx";
import { CardPage } from "./CardPage.tsx";
import "@/styles/globals.css";
import "@/styles/app.css";

function BoardsPage() {
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [title, setTitle] = useState("");
  const navigate = useNavigate();
  useEffect(() => { void api<{ boards: Board[] }>("/boards").then((data) => setBoards(data.boards)); }, []);
  if (!boards) return <PageMessage loading>Loading…</PageMessage>;
  if (boards.length === 1 && !window.location.search.includes("all")) return <Navigate to={boardPath(boards[0]!.id)} replace />;
  return (
    <main className="mx-auto grid w-full max-w-xl gap-6 px-5 py-12">
      <header className="flex items-center justify-between gap-3">
        <h1 className="text-title-2-semibold text-text-primary">Boards</h1>
        <ThemeToggle appearance="segmented" size="small" />
      </header>
      {!boards.length ? <p className="text-body-regular text-text-secondary">No boards yet. Create one here, or run /boardchief in a project folder with Claude Code or Codex.</p> : null}
      <ul className="grid gap-2">
        {boards.map((board) => (
          <li key={board.id}>
            <RouteButton variant="secondary" className="w-full justify-start" to={boardPath(board.id)}>{board.title}</RouteButton>
          </li>
        ))}
      </ul>
      <form className="flex items-start gap-2" onSubmit={async (event) => {
        event.preventDefault();
        try {
          const { board } = await send<{ board: Board }>("/boards", "POST", { title });
          navigate(boardPath(board.id));
        } catch (failure) {
          reportProblem(failure, "The board was not created");
        }
      }}>
        <Input className="flex-1" value={title} placeholder="New board" aria-label="New board title" onChange={setTitle} />
        <Button type="submit" leadingIcon={RiAddLine} disabled={!title.trim()}>Create</Button>
      </form>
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
  const { board, card } = useParams();
  return <Suspense fallback={<PageMessage loading>Loading the review…</PageMessage>}><Swipeview key={`${board}/${card ?? ""}`} boardId={board!} {...(card ? { cardId: card } : {})} /></Suspense>;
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
  { path: "/b/:board/c/:card/swipeview", element: <SwipeviewRoute /> },
  { path: "*", element: <PageMessage back={{ to: "/?all", label: "All boards" }}>Nothing here.</PageMessage> },
]);

// Dark until the owner picks a theme: BoardUI's toggle reads only what is stored, and falls back to light.
if (!localStorage.getItem(THEME_STORAGE_KEY)) applyTheme("dark");
else applyTheme(localStorage.getItem(THEME_STORAGE_KEY) === "dark" ? "dark" : "light", { persist: false });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DirectionProvider locale="en-US">
      <RouterProvider router={router} />
      <Toaster position="bottom-end" />
    </DirectionProvider>
  </StrictMode>,
);
