export const NON_BUILD_QUEUE_MAX_BYTES: number;

export function reserveStorage(
  home: string,
  job: string,
  directory: string,
  storage: {
    role: string;
    budgetBytes?: number;
    minimumFreeBytes: number;
    build?: boolean;
    transient?: boolean;
    usageDirectory?: string;
    baselineBytes?: number;
  },
): Promise<null | (() => Promise<void>)>;

export function finishReservation(home: string, job: string): Promise<void>;

export function prepareBuildReservation(
  cwd: string,
  vmInstall: boolean | undefined,
  job: string,
  options?: { build?: boolean },
): Promise<{
  release: null | (() => Promise<void>);
  trackChild: undefined | ((pid: number) => Promise<void>);
}>;

export function withBuildReservation<T>(
  cwd: string,
  vmInstall: boolean,
  run: (trackChild?: (pid: number) => Promise<void>) => Promise<T>,
  job?: string,
  options?: { build?: boolean },
): Promise<T>;

export function reserveBuild(
  cwd: string,
  vmInstall: boolean | undefined,
  job: string,
  options?: { build?: boolean },
): Promise<null | (() => Promise<void>)>;

export function checkWorkloadStorage<
  T extends {
    directory: string;
    expectedBytes?: number;
    minimumFreeBytes?: number;
  },
>(
  request: T,
  byteAdmission: (input: T) => Promise<unknown>,
  home?: string,
): Promise<void>;
