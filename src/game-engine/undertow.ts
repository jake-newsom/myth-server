import type { BoardPosition, GameBoard } from "../types/game.types";

// Both search and placement use occupied neighbours of Te Parata as landing spots.
export function undertowTargets(board: GameBoard, owner: string, placement: BoardPosition) {
  const pairs: (BoardPosition & { swapWith: BoardPosition })[] = [];
  const { x, y } = placement;
  const partners = [
    { x, y: y - 1 }, { x: x + 1, y }, { x, y: y + 1 }, { x: x - 1, y },
  ].filter(pos => board[pos.y]?.[pos.x]?.card);
  board.forEach((row, y) => row.forEach(({ card }, x) => {
    if (!card || card.owner === owner) return;
    for (const swapWith of partners) {
      if (swapWith.x === x && swapWith.y === y) continue;
      pairs.push({ x, y, swapWith });
    }
  }));
  return pairs;
}
