import qrcode from 'qrcode-generator';
import { useMemo } from 'preact/hooks';
import { cx } from './cx';

export interface QrCodeProps {
  value: string;
  /** Text alternative. Say what the code opens, not what it looks like. */
  label: string;
  class?: string;
}

/** An SVG QR code, dark on light in both colour schemes so that scanners read it. */
export function QrCode(props: QrCodeProps) {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(props.value);
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    }
    return { size: n + 8, path: d };
  }, [props.value]);
  return (
    <div class={cx('qr', props.class)}>
      <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={props.label} shape-rendering="crispEdges">
        <rect class="qr__bg" width={size} height={size} />
        <path class="qr__fg" d={path} />
      </svg>
    </div>
  );
}
