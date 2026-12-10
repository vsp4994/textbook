import { Icon } from './Icon';

export interface EmptyStateProps {
  icon: string;
  title: string;
  subtitle: string;
}

export const EmptyState = ({ icon, title, subtitle }: EmptyStateProps) => (
  <div className="empty-state empty-state-hero">
    <div className="empty-state-icon">
      <Icon name={icon} />
    </div>
    <h2 className="empty-state-title">{title}</h2>
    <p className="empty-state-subtitle">{subtitle}</p>
  </div>
);
