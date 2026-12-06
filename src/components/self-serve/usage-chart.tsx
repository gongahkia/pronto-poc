import type { UsageDay } from "@/lib/analytics/usage";

export function UsageChart({ days }: { days: UsageDay[] }) {
  const peak = Math.max(0, ...days.map(day => Math.max(day.modelCalls, day.deliveredReplies)));
  const interval = Math.max(1, Math.ceil(peak / 3));
  const tickCount = Math.ceil(peak / interval);
  const max = interval * tickCount;
  const number = new Intl.NumberFormat("en-SG");

  return <figure className="ss-usage-activity" aria-labelledby="usage-activity-heading">
    <figcaption><h3 id="usage-activity-heading">Daily activity</h3></figcaption>
    {max === 0 ? <p className="ss-muted">No replies or model calls recorded this month.</p> : <>
      <div className="ss-usage-legend ss-muted" aria-hidden="true">
        <span><i className="ss-usage-reply" /> Pronto replies</span>
        <span><i className="ss-usage-model" /> Model calls</span>
      </div>
      <div className="ss-usage-plot" aria-hidden="true">
        <div className="ss-usage-axis">
          {Array.from({ length: tickCount + 1 }, (_, index) => (
            <span key={index}>{number.format((tickCount - index) * interval)}</span>
          ))}
        </div>
        <div className="ss-usage-days" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
          {Array.from({ length: tickCount + 1 }, (_, index) => (
            <div className="ss-usage-gridline" key={index} style={{ bottom: `${index / tickCount * 100}%` }} />
          ))}
          {days.map((day, index) => <div className="ss-usage-day" key={day.date}
            title={`${day.date} UTC\nPronto replies: ${number.format(day.deliveredReplies)}\nModel calls: ${number.format(day.modelCalls)}`}>
            <div className="ss-usage-reply" style={{ height: `${day.deliveredReplies / max * 100}%` }} />
            <div className="ss-usage-model" style={{ height: `${day.modelCalls / max * 100}%` }} />
            {(index % 7 === 0 && index < days.length - 3 || index === days.length - 1) && (
              <span className="ss-usage-day-label">{index + 1}</span>
            )}
          </div>)}
        </div>
      </div>
      <p className="ss-usage-axis-caption ss-muted" aria-hidden="true">Day of month (UTC)</p>
      <table className="sr-only">
        <caption>Daily activity in UTC</caption>
        <thead><tr><th scope="col">Date</th><th scope="col">Pronto replies</th><th scope="col">Model calls</th></tr></thead>
        <tbody>{days.map(day => <tr key={day.date}>
          <th scope="row">{day.date}</th><td>{number.format(day.deliveredReplies)}</td><td>{number.format(day.modelCalls)}</td>
        </tr>)}</tbody>
      </table>
    </>}
  </figure>;
}
