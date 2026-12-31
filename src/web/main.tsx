import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider, useNavigate, useParams } from "react-router";
import type { Board } from "../core/model.ts";
import { api, boardPath, DEMO, send, startDemo } from "./api.ts";
import { applyTheme, THEME_STORAGE_KEY, ThemeToggle } from "@/components/application/theme/theme-toggle";
import { Button } from "@/components/base/buttons/button";
import { LinkButton } from "@/components/base/buttons/link-button";
import { Input } from "@/components/base/input/input";
import { Toaster } from "@/components/base/toast/toast";
import { DirectionProvider } from "@/components/foundations/direction/direction";
import { RiAddLine, RiStackLine } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { allSwipeviewPath } from "./review.ts";
import { PageMessage, reportProblem, RouteButton } from "./ui.tsx";
import { Wordmark } from "./BrandMark.tsx";
import { BoardPage } from "./Board.tsx";
import { CardPage } from "./CardPage.tsx";
import { Swipeview } from "./Swipeview.tsx";
import "@/styles/globals.css";
import "@/styles/app.css";

/** A board on the boards page: with how many of its cards wait on the owner. */
type ListedBoard = Board & { waiting: number };

function BoardsPage() {
  const [boards, setBoards] = useState<ListedBoard[] | null>(null);
  const [title, setTitle] = useState("");
  const navigate = useNavigate();
  useEffect(() => { void api<{ boards: ListedBoard[] }>("/boards").then((data) => setBoards(data.boards)); }, []);
  if (!boards) return <PageMessage loading>Loading…</PageMessage>;
  if (boards.length === 1 && !window.location.search.includes("all")) return <Navigate to={boardPath(boards[0]!.id)} replace />;
  const waiting = boards.reduce((sum, board) => sum + board.waiting, 0);
  const first = boards.find((board) => board.waiting > 0);
  return (
    <main className="mx-auto grid w-full max-w-xl gap-6 px-5 py-12">
      <header className="flex items-start justify-between gap-3">
        <div className="grid gap-1.5">
          <Wordmark className="h-5 w-auto text-text-primary" />
          <h1 className="text-title-2-semibold text-text-primary">{DEMO ? "Demo boards" : "Boards"}</h1>
        </div>
        <ThemeToggle appearance="segmented" size="small" />
      </header>
      {DEMO ? <p className="text-body-regular text-text-secondary">Made-up boards to try BoardChief. Click anything: a reload brings them back as they were.</p> : null}
      {/* What waits on the owner, from every board: one Swipeview that goes from board to board. */}
      {first ? <RouteButton leadingIcon={RiStackLine} className="justify-center" to={allSwipeviewPath(first.id, [])}>{`Review all · ${waiting} waiting on you`}</RouteButton> : null}
      {!boards.length ? <p className="text-body-regular text-text-secondary">No boards yet. Create one here, or ask your agent to set up BoardChief for a project.</p> : null}
      <ul className="grid gap-2">
        {boards.map((board) => (
          <li key={board.id}>
            {/* The label holds the title and the count: it fills the row, so the count sits at the end. */}
            <RouteButton variant="secondary" className="w-full justify-start *:flex-1" to={boardPath(board.id)}>
              <span className="flex w-full items-center gap-2">
                <span className="flex-1 truncate text-start">{board.title}</span>
                {board.waiting ? <Chip variant="caption" color="yellow">{`${board.waiting} your turn`}</Chip> : null}
              </span>
            </RouteButton>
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
      {/* A whole page load, outside this router: the demo starts its own copy of the boards. */}
      {!DEMO ? <LinkButton variant="secondary" size="small" className="justify-self-start" href="/demo">Demo boards to show someone</LinkButton> : null}
    </main>
  );
}

function BoardRoute() {
  const { board } = useParams();
  return <BoardPage key={board} boardId={board!} />;
}

// Every page is in the one bundle: a page opened before a deploy would not find a part loaded later.
function SwipeviewRoute() {
  const { board, card } = useParams();
  return <Swipeview key={`${board}/${card ?? ""}`} boardId={board!} {...(card ? { cardId: card } : {})} />;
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
], DEMO ? { basename: "/demo" } : {});

// Dark until the owner picks a theme: BoardUI's toggle reads only what is stored, and falls back to light.
if (!localStorage.getItem(THEME_STORAGE_KEY)) applyTheme("dark");
else applyTheme(localStorage.getItem(THEME_STORAGE_KEY) === "dark" ? "dark" : "light", { persist: false });

const root = createRoot(document.getElementById("root")!);
if (DEMO) {
  try {
    await startDemo();
  } catch (failure) {
    root.render(<PageMessage>{failure instanceof Error ? failure.message : String(failure)}</PageMessage>);
    throw failure;
  }
}
root.render(
  <StrictMode>
    <DirectionProvider locale="en-US">
      <RouterProvider router={router} />
      <Toaster position="bottom-end" />
    </DirectionProvider>
  </StrictMode>,
);
