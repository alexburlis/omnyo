export interface ParsedReleaseVersion {
  numeric: string;
  major: number;
  minor: number;
  patch: number;
  revision: number | null;
}

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export declare const RELEASE_VERSION_PATTERN: RegExp;

export declare function parseReleaseVersion(
  value: unknown,
): ParsedReleaseVersion | null;
export declare function parseSemver(value: unknown): ParsedSemver | null;
export declare function compareSemver(
  left: string,
  right: string,
): -1 | 0 | 1 | null;
export declare function isNewerSemver(
  candidate: string,
  current: string,
): boolean;
export declare function compareSemverCore(
  left: string,
  right: string,
): -1 | 0 | 1 | null;
export declare function compareReleaseNumbers(
  left: string,
  right: string,
): -1 | 0 | 1;
export declare function compareReleaseVersions(
  left: string,
  right: string,
): -1 | 0 | 1;
export declare function macBundleVersion(version: string): string;
export declare function deriveAndroidVersionCode(version: string): number;
