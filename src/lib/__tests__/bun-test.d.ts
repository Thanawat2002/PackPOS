declare module 'bun:test' {
  export function describe(name: string, fn: () => void): void;
  export function test(name: string, fn: () => void | Promise<void>): void;
  export function expect<T>(actual: T): {
    toBe(expected: T): void;
    toEqual(expected: unknown): void;
    toContain(expected: unknown): void;
    toBeNull(): void;
    rejects: { toThrow(message?: string): Promise<void> };
    not: {
      toBe(expected: T): void;
      toEqual(expected: unknown): void;
      toContain(expected: unknown): void;
      toBeNull(): void;
    };
  };
}
