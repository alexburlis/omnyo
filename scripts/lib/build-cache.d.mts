export function sha256Hex(input: string | Uint8Array): string;

export function resolveGitDirsSync(
  startDir: string,
): { gitDir: string; gitCommonDir: string } | null;

export function resolveGitCommonCacheDir(
  startDir: string,
  namespace: string,
  fallbackDir: string,
): string;
export function resolveGitCommonCacheDir(
  startDir: string,
  namespace: string,
  fallbackDir?: string | null,
): string | null;

export function readGitHeadRevisionSync(startDir: string): string | null;

export function atomicWriteFile(
  targetPath: string,
  data: string | Uint8Array,
): Promise<void>;

export function mapLimit<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]>;

export function readPackageVersion(
  req: {
    resolve: {
      (id: string): string;
      paths?: (request: string) => string[] | null;
    };
  },
  specifier: string,
): Promise<string>;
