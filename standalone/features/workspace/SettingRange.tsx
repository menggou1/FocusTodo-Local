import type { CSSProperties, PointerEvent } from 'react';

export const settingRangeThumbRadius = 5;

export function settingRangeFraction(input: HTMLInputElement, clientX: number) {
  // Match the travel of the shared ten-pixel thumb, whose center is inset at both ends.
  const {left, width} = input.getBoundingClientRect();
  return Math.min(1, Math.max(0,
    (clientX - left - settingRangeThumbRadius) / Math.max(1, width - 2 * settingRangeThumbRadius)));
}

export function CropZoom({label, value, disabled, change}: {
  label: string; value: number; disabled: boolean; change(value: number): void;
}) {
  const min = 1, max = 4, stepsPerUnit = 20;
  function move(event: PointerEvent<HTMLInputElement>) {
    const fraction = settingRangeFraction(event.currentTarget, event.clientX);
    change(min + Math.round(fraction * (max - min) * stepsPerUnit) / stepsPerUnit);
  }

  return <label className="avatar-crop-zoom">{label}
    <input className="legacy-setting-range" type="range" min={min} max={max} step={1/stepsPerUnit}
      style={{'--range-fill':(value - min) / (max - min) * 100 + '%'} as CSSProperties}
      value={value} disabled={disabled} onChange={event=>change(event.currentTarget.valueAsNumber)}
      onPointerDown={event=>{
        if(disabled || !event.isPrimary || event.button !== 0)return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        move(event);
      }}
      onPointerMove={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))move(event)}}
      onPointerUp={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))move(event)}}
    />
  </label>;
}
