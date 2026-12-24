import Link from '@app/components/router/AppLink';
import type { ReactNode } from 'react';

interface AdminButtonProps {
  children: ReactNode;
  pending?: boolean;
  pendingLabel?: ReactNode;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
  variant?:
    | 'default'
    | 'primary'
    | 'secondary'
    | 'outline'
    | 'ghost'
    | 'danger';
  className?: string;
  type?: 'button' | 'submit' | 'reset';
}

export function AdminButton({
  children,
  pending = false,
  pendingLabel = '处理中…',
  onClick,
  href,
  disabled = false,
  variant = 'default',
  className = '',
  type = 'button',
}: AdminButtonProps) {
  const unavailable = Boolean(disabled || pending);
  const content = pending ? pendingLabel : children;
  const classes = `admin-btn ${variant === 'primary' ? 'admin-btn-primary' : variant === 'danger' ? 'admin-btn-danger' : variant === 'ghost' ? 'admin-btn-quiet' : ''} ${className}`;
  return href && !unavailable ? (
    <Link href={href} className={classes}>
      {content}
    </Link>
  ) : (
    <button
      type={type}
      className={classes}
      disabled={unavailable}
      aria-busy={pending || undefined}
      onClick={onClick}
    >
      {content}
    </button>
  );
}
