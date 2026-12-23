export function searchAbilities<T>(
  items: readonly T[],
  query: string,
  options?: { getExtraText?: (item: T) => string }
): T[];
