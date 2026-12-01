
type StatusCardProps = {
  title: string;
  status: string;
  state: 'online' | 'offline' | 'checking' | 'waiting';
};

export default function StatusCard({
  title,
  status,
  state,
}: StatusCardProps) {
  return (
    <article className="dashboard-status-item">
      <h3>{title}</h3>
      <p className={`dashboard-status-value status-${state}`} role="status" aria-live="polite">{status}</p>
    </article>
  );
}
