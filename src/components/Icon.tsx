import React from 'react';

export interface IconProps {
  name: string;
  size?: number | string;
  color?: string;
  className?: string;
  style?: React.CSSProperties;
  onClick?: (e: React.MouseEvent<HTMLSpanElement>) => void;
}

export const Icon: React.FC<IconProps> = ({
  name,
  size,
  color,
  className = '',
  style,
  onClick,
}) => {
  const iconStyle: React.CSSProperties = {
    ...(style || {}),
    ...(size ? { fontSize: typeof size === 'number' ? `${size}px` : size } : {}),
    ...(color ? { color } : {}),
  };

  return (
    <span
      className={`ri ${name} ${className}`}
      style={iconStyle}
      onClick={onClick}
      aria-hidden="true"
    />
  );
};