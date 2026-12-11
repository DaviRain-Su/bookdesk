export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function fileName(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}
