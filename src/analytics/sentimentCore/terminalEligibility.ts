/** A path-dependent quote is not a direct terminal probability observation. */
export function terminalEligibility(diagnostics: unknown): { usable: boolean; reason: string | null } {
  const d = diagnostics as { constraintKinds?: Record<string, number>; inputProvenance?: { constraints?: { kind: string }[] }; identification?: { status?: string }; qualityGate?: { status?: string } } | null;
  const kinds = d?.constraintKinds;
  const inputs = d?.inputProvenance?.constraints;
  const allowed = ['ABOVE', 'RANGE', 'UP_DOWN'];
  if (!kinds || !Object.values(kinds).some((n) => n > 0) ||
      Object.entries(kinds).some(([kind, n]) => !Number.isInteger(n) || n < 0 || (n > 0 && !allowed.includes(kind))) ||
      !inputs?.length || inputs.some((i) => !allowed.includes(i.kind)) ||
      inputs.length !== Object.values(kinds).reduce((a, b) => a + b, 0) ||
      Object.entries(kinds).some(([kind, n]) => inputs.filter((i) => i.kind === kind).length !== n))
    return { usable: false, reason: 'nonterminal_or_unknown_inputs' };
  if (d?.identification?.status !== 'identified' || !['passed', 'warning'].includes(d?.qualityGate?.status ?? ''))
    return { usable: false, reason: 'unusable_fit' };
  return { usable: true, reason: null };
}
