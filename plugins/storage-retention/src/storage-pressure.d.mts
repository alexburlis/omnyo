export function reserveStorage(
  home: string,
  job: string,
  directory: string,
  storage: { role: string; budgetBytes: number; minimumFreeBytes: number },
): Promise<null | (() => Promise<void>)>;
export function finishReservation(home: string, job: string): Promise<void>;
export function withBuildReservation<T>(
  cwd: string,
  vmInstall: boolean,
  run: () => Promise<T>,
): Promise<T>;
