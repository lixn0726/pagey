declare module "*.css";

declare module "bun:test" {
  export function describe(name: string, fn: () => void): void;
  export function test(name: string, fn: () => void): void;
  export function expect<T>(actual: T): {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toContain(expected: string): void;
    toBeLessThan(expected: number): void;
    toBeNull(): void;
    not: {
      toBeNull(): void;
    };
  };
}
