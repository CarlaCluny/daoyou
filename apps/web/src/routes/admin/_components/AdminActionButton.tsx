import { Button as DesignButton } from '@app/components/design-system/button';
import { cn } from '@app/lib/cn';
import type { ComponentProps } from 'react';
import { AdminButton } from './AdminButton';

const variantClass = {
  default: '',
  primary: 'admin-btn-primary',
  secondary: '',
  outline: '',
  ghost: 'admin-btn-quiet',
};

/** 后台外观的按钮，参数与设计系统的 Button 相同；图标按钮仍用原样式。 */
export function Button(props: ComponentProps<typeof DesignButton>) {
  if (props.variant === 'icon') return <DesignButton {...props} />;
  const { variant, className, ...rest } = props;
  return (
    <DesignButton
      {...rest}
      plain
      className={cn('admin-btn', variantClass[variant ?? 'default'], className)}
    />
  );
}

export function ButtonLink(
  props: Pick<
    ComponentProps<typeof AdminButton>,
    'children' | 'className' | 'disabled' | 'variant'
  > & { href: string },
) {
  return <AdminButton {...props} />;
}
