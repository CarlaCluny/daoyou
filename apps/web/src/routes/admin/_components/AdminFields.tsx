import { cn } from '@app/lib/cn';
import type { HTMLInputTypeAttribute, KeyboardEvent, ReactNode } from 'react';

/** 后台表单统一使用原生控件：抽屉与下拉层在移动端也能可靠叠放。 */
const fieldSizes = { sm: 'px-2 py-2 text-sm', md: 'px-3 py-3 text-base' };
type FieldSize = keyof typeof fieldSizes;

function fieldClass(size: FieldSize = 'md', disabled = false) {
  return cn(
    'text-ink placeholder:text-ink-secondary/60 bg-paper/70 border-ink/20 focus:border-crimson w-full border font-sans leading-[1.6] focus:outline-none',
    fieldSizes[size],
    disabled && 'cursor-not-allowed opacity-50',
  );
}

interface FieldProps {
  label?: ReactNode;
  hint?: ReactNode;
  error?: string;
  labelClassName?: string;
  children: ReactNode;
}

function FieldFrame({
  label,
  hint,
  error,
  labelClassName,
  children,
}: FieldProps) {
  return (
    <label className="flex flex-col gap-1">
      {label && (
        <span
          className={cn(
            'text-ink font-semibold tracking-[0.08em]',
            labelClassName,
          )}
        >
          {label}
        </span>
      )}
      {children}
      {hint && !error && (
        <span className="text-ink-secondary text-[0.82rem]">{hint}</span>
      )}
      {error && <span className="text-crimson text-[0.82rem]">{error}</span>}
    </label>
  );
}

interface AdminInputProps extends Omit<FieldProps, 'children'> {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
  rows?: number;
  maxLength?: number;
  disabled?: boolean;
  type?: HTMLInputTypeAttribute;
  min?: number;
  max?: number;
  size?: FieldSize;
  id?: string;
  'aria-label'?: string;
  onKeyDown?: (
    event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => void;
}

export function AdminInput({
  label,
  hint,
  error,
  labelClassName,
  onChange,
  multiline = false,
  rows = 4,
  size,
  type = 'text',
  min,
  max,
  disabled,
  ...props
}: AdminInputProps) {
  const className = cn(
    fieldClass(size, disabled),
    multiline && 'battle-scroll min-h-24 resize-y',
  );
  return (
    <FieldFrame {...{ label, hint, error, labelClassName }}>
      {multiline ? (
        <textarea
          {...props}
          rows={rows}
          disabled={disabled}
          className={className}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          {...props}
          type={type}
          min={min}
          max={max}
          disabled={disabled}
          className={className}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </FieldFrame>
  );
}

interface AdminSelectProps extends FieldProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  size?: FieldSize;
  className?: string;
}

export function AdminSelect({
  label,
  hint,
  error,
  labelClassName,
  value,
  onChange,
  disabled,
  size,
  className,
  children,
}: AdminSelectProps) {
  return (
    <FieldFrame {...{ label, hint, error, labelClassName }}>
      <select
        value={value}
        disabled={disabled}
        className={cn(fieldClass(size, disabled), className)}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
    </FieldFrame>
  );
}
