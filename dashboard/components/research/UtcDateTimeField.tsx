'use client';

/** Separate native controls keep seconds/milliseconds readable on narrow screens.
 * The value stays a UTC wall-clock string; never convert through local timezone.
 */
export default function UtcDateTimeField({ label, name, value, onChange, max }: {
  label: string; name: string; value: string; onChange: (value: string) => void; max?: string;
}) {
  const [date = '', time = ''] = value.split('T');
  const [maxDate, maxTime] = (max ?? '').replace(/Z$/, '').split('T');
  return <fieldset className="utc-field">
    <legend>{label}</legend>
    <div className="utc-field-controls">
      <label>Date<input name={`${name}-date`} aria-label={`${label} date`} type="date" required
        max={maxDate || undefined} value={date} onChange={event => onChange(`${event.target.value}T${time}`)} /></label>
      <label>Time · UTC<input name={`${name}-time`} aria-label={`${label} time`} type="time" step="0.001" required
        max={date === maxDate ? maxTime : undefined} value={time} onChange={event => onChange(`${date}T${event.target.value}`)} /></label>
    </div>
  </fieldset>;
}
