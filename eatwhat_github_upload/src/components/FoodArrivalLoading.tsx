import { ListFilter, Utensils } from "lucide-react";

export default function FoodArrivalLoading({
  title,
  detail,
}: {
  title: string;
  detail: string;
}) {
  return (
    <section
      className="screen decision-loading-screen"
      aria-live="polite"
      aria-label={title}
    >
      <div className="decision-loading-mark" aria-hidden="true">
        <Utensils size={24} />
        <ListFilter size={17} />
      </div>
      <h1>{title}</h1>
      <p>{detail}</p>
      <div className="decision-loading-lines" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </section>
  );
}
