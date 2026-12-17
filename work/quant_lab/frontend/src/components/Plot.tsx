import { useEffect, useRef } from "react";
import Plotly from "plotly.js-dist-min";

interface Props {
  data: any[];
  layout: any;
  config?: any;
  onClick?: (ev: any) => void;
  onRelayout?: (ev: any) => void;
  className?: string;
}

/** Thin Plotly wrapper: Plotly.react on change + auto-resize to its container. */
export default function Plot({ data, layout, config, onClick, onRelayout, className }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const handlers = useRef({ onClick, onRelayout });
  handlers.current = { onClick, onRelayout };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    Plotly.react(el, data, { autosize: true, ...layout }, {
      displayModeBar: false,
      responsive: false,
      doubleClick: "reset",
      ...config,
    });
  }, [data, layout, config]);

  useEffect(() => {
    const el: any = ref.current!;
    const click = (ev: any) => handlers.current.onClick?.(ev);
    const relayout = (ev: any) => handlers.current.onRelayout?.(ev);
    // listeners attach after first plot
    const attach = () => {
      el.on?.("plotly_click", click);
      el.on?.("plotly_relayout", relayout);
    };
    attach();
    const ro = new ResizeObserver(() => {
      if (el.isConnected && el.offsetWidth > 0 && el.offsetHeight > 0) Plotly.Plots.resize(el);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      el.removeAllListeners?.("plotly_click");
      el.removeAllListeners?.("plotly_relayout");
    };
  }, []);

  // Capture the node now: by the time React runs unmount cleanups, ref.current is already null.
  useEffect(() => {
    const el = ref.current;
    return () => {
      if (el) {
        try {
          Plotly.purge(el);
        } catch {
          /* already gone */
        }
      }
    };
  }, []);

  return <div ref={ref} className={className} style={{ width: "100%", height: "100%" }} />;
}
