import { useId } from "react";

interface Props<T extends string> {
  label: string;
  options: { value: NoInfer<T>; label: string; code?: boolean }[];
  value: T;
  onChange: (value: NoInfer<T>) => void;
}

/** One-of-a-few choice, styled as a strip of ticket stubs. Arrow keys work as in any radio group. */
export function Segmented<T extends string>({ label, options, value, onChange }: Props<T>) {
  const name = useId();
  return (
    <fieldset className="segmented">
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <label key={option.value} className={option.code ? "code" : undefined}>
          <input
            type="radio"
            className="sr-only"
            name={name}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </fieldset>
  );
}
