export default function Arrow({ diagonal = true }: { diagonal?: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d={diagonal ? 'M5 15 15 5M5 5h10v10' : 'M3 10h14M11 4l6 6-6 6'} stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
