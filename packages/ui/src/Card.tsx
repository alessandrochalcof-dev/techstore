import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

export interface CardProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: ReactNode;
  footer?: ReactNode;
}

export function Card({ title, footer, className, children, ...rest }: CardProps) {
  return (
    <div
      className={cn('rounded-lg border border-slate-200 bg-white shadow-sm', className)}
      {...rest}
    >
      {title != null && (
        <div className="border-b border-slate-200 px-5 py-3 text-base font-semibold text-slate-900">
          {title}
        </div>
      )}
      <div className="p-5">{children}</div>
      {footer != null && (
        <div className="border-t border-slate-200 bg-slate-50 px-5 py-3">{footer}</div>
      )}
    </div>
  );
}
