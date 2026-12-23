export type SecretBinding = { get(): Promise<string> } | string | undefined;

export async function readSecret(binding: SecretBinding): Promise<string | null> {
  if (!binding) return null;
  if (typeof binding === 'string') {
    const trimmed = binding.trim();
    return trimmed ? trimmed : null;
  }
  const value = await binding.get();
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}
