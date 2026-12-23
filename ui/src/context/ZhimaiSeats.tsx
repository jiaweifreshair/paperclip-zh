import { createContext, useContext, useMemo } from "react";
import { describeSeats, type Seat, type SceneRecord } from "../lib/zhimai-work";

export type Board = {
  id: string;
  seats: Seat[];
  records: SceneRecord[];
  connected: boolean;
  asOf?: string;
  unavailable: boolean;
  pending: boolean;
  refreshing: boolean;
  refresh: () => void;
};

export const SeatContext = createContext<ReadonlyMap<string, Seat>>(new Map());
export const WorkContext = createContext<Board | null>(null);
export function useZhimaiSeat(agentId?: string) {
  const seats = useContext(SeatContext);
  return agentId ? seats.get(agentId) : undefined;
}

export function useZhimaiWork() {
  return useContext(WorkContext);
}


export function useSeatActivity() {
  const board = useZhimaiWork();
  return useMemo(() => new Map(board ? describeSeats(board.seats, board.records, [], board.connected)
    .map(person => [person.agentId, person] as const) : []), [board?.seats, board?.records, board?.connected]);
}
