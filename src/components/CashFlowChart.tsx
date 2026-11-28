import { useState } from 'react';
import { formatMoney } from '../shared/types';

interface CashFlowPoint {
  month: string;
  label: string;
  money_in_cents: number;
  money_out_cents: number;
}

interface CashFlowChartProps {
  data: CashFlowPoint[];
  currency: string;
}

export function CashFlowChart({ data, currency }: CashFlowChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const maxVal = Math.max(
    10000,
    ...data.flatMap((d) => [d.money_in_cents, d.money_out_cents]),
  );
  // Round up neatly for Y axis
  const chartHeight = 200;
  const chartWidth = 640;
  const padLeft = 64;
  const padRight = 16;
  const padTop = 16;
  const padBottom = 34;
  const innerW = chartWidth - padLeft - padRight;
  const innerH = chartHeight - padTop - padBottom;

  const groupWidth = data.length > 0 ? innerW / data.length : innerW;
  const barWidth = Math.min(26, Math.max(12, groupWidth * 0.28));

  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const hovered = hoveredIdx !== null ? data[hoveredIdx] : null;

  return (
    <div className="w-full">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
        <div className="flex items-center gap-6 text-xs text-slate-600">
          <span className="inline-flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-xs bg-emerald-700 inline-block" />
            Money in
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-xs bg-slate-400 inline-block" />
            Money out
          </span>
        </div>
        <div className="text-xs text-slate-500 font-mono tabular-nums min-h-[18px]">
          {hovered ? (
            <span>
              {hovered.label} · In {formatMoney(hovered.money_in_cents, currency)} · Out{' '}
              {formatMoney(hovered.money_out_cents, currency)}
            </span>
          ) : (
            <span>Hover a month to inspect totals</span>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${chartWidth} ${chartHeight}`}
        className="w-full h-56 overflow-visible select-none"
        role="img"
        aria-label="Six month money in and money out bar chart"
      >
        {ticks.map((t) => {
          const y = padTop + innerH - t * innerH;
          const val = Math.round(maxVal * t);
          return (
            <g key={t}>
              <line
                x1={padLeft}
                y1={y}
                x2={chartWidth - padRight}
                y2={y}
                stroke="#e2e8f0"
                strokeDasharray={t === 0 ? undefined : '3 3'}
              />
              <text
                x={padLeft - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-slate-400 text-[10px] font-mono tabular-nums"
              >
                {formatMoney(val, currency).replace(/\.00$/, '')}
              </text>
            </g>
          );
        })}

        {data.map((d, idx) => {
          const cx = padLeft + groupWidth * idx + groupWidth / 2;
          const inH = Math.max(2, (d.money_in_cents / maxVal) * innerH);
          const outH = Math.max(2, (d.money_out_cents / maxVal) * innerH);
          const isHovered = hoveredIdx === idx;

          return (
            <g
              key={d.month}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            >
              <rect
                x={cx - groupWidth / 2}
                y={padTop}
                width={groupWidth}
                height={innerH}
                fill={isHovered ? '#f8fafc' : 'transparent'}
              />
              <rect
                x={cx - barWidth - 2}
                y={padTop + innerH - (d.money_in_cents === 0 ? 0 : inH)}
                width={barWidth}
                height={d.money_in_cents === 0 ? 0 : inH}
                rx={3}
                className={isHovered ? 'fill-emerald-600' : 'fill-emerald-700'}
              />
              <rect
                x={cx + 2}
                y={padTop + innerH - (d.money_out_cents === 0 ? 0 : outH)}
                width={barWidth}
                height={d.money_out_cents === 0 ? 0 : outH}
                rx={3}
                className={isHovered ? 'fill-slate-500' : 'fill-slate-400'}
              />
              <text
                x={cx}
                y={chartHeight - 10}
                textAnchor="middle"
                className={`text-[11px] ${isHovered ? 'fill-slate-900 font-medium' : 'fill-slate-500'}`}
              >
                {d.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
