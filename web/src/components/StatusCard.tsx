
type StatusCardProps = {
  title: string;
  status: string;
  description: string;
  icon: string;
};

export default function StatusCard({
  title,
  status,
  description,
  icon,
}: StatusCardProps) {
  return (
    <article className="stat-card">
      <div className="stat-title">
        <span>{title}</span>
        <span aria-hidden="true">{icon}</span>
      </div>

      <h3>{status}</h3>
      <p>{description}</p>
    </article>
  );
}
