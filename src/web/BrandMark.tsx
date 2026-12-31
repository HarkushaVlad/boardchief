import { cx } from "@/utils/cx";

const ARC_PATH =
  "M102.4 111.3 C102.4 112.3 102.2 115.5 102.0 117.5 C101.7 119.5 101.4 121.5 101.0 123.5 C100.6 125.4 100.1 127.4 99.5 129.2 C99.0 131.1 98.3 132.9 97.6 134.6 C96.9 136.4 96.1 138.1 95.2 139.7 C94.3 141.3 93.4 142.9 92.3 144.3 C91.3 145.8 90.2 147.2 89.1 148.5 C87.9 149.8 86.7 151.0 85.4 152.2 C84.1 153.3 82.8 154.4 81.4 155.3 C80.0 156.3 78.5 157.1 77.1 157.9 C75.6 158.6 74.1 159.3 72.5 159.8 C71.0 160.4 69.4 160.8 67.8 161.2 C66.2 161.5 64.6 161.7 63.0 161.9 C61.4 162.0 59.7 162.0 58.1 162.0 C56.5 161.9 54.9 161.7 53.3 161.4 C51.7 161.1 50.1 160.7 48.5 160.2 C47.0 159.7 45.4 159.1 43.9 158.4 C42.5 157.7 41.0 156.8 39.6 155.9 C38.2 155.0 36.8 154.0 35.5 152.9 C34.2 151.9 32.9 150.7 31.8 149.4 C30.6 148.1 29.4 146.8 28.4 145.3 C27.3 143.9 26.3 142.4 25.4 140.8 C24.5 139.2 23.7 137.5 22.9 135.8 C22.2 134.1 21.5 132.3 20.9 130.5 C20.3 128.6 19.7 126.7 19.3 124.8 C18.9 122.9 18.5 120.9 18.2 118.9 C17.9 116.9 17.7 114.8 17.6 112.7 C17.5 110.7 17.5 108.6 17.5 106.4 C17.5 104.3 17.6 102.2 17.8 100.1 C18.0 97.9 18.2 95.8 18.5 93.7 C18.9 91.6 19.3 89.4 19.7 87.3 C20.1 85.2 20.6 83.1 21.2 81.1 C21.8 79.0 22.4 77.0 23.1 75.0 C23.7 73.0 24.5 71.1 25.2 69.2 C26.0 67.3 26.8 65.4 27.6 63.6 C28.5 61.8 29.4 60.1 30.3 58.4 C31.2 56.7 32.2 55.1 33.1 53.6 C34.1 52.0 35.1 50.6 36.2 49.2 C37.2 47.8 38.2 46.5 39.3 45.3 C40.4 44.1 41.5 43.0 42.6 41.9 C43.7 40.9 44.8 40.0 45.9 39.1 C47.1 38.3 48.2 37.6 49.4 36.9 C50.5 36.3 51.7 35.7 52.9 35.3 C54.0 34.9 55.2 34.6 56.4 34.3 C57.5 34.1 58.7 34.0 59.9 34.0 C61.1 34.0 62.2 34.1 63.4 34.3 C64.6 34.5 65.8 34.8 66.9 35.2 C68.1 35.7 69.8 36.5 70.4 36.8";

const CHECK_PATH = "M41 104 L59 123 L106 64";

/** The BoardChief mark on its own (board header). Rides currentColor so theme toggles apply immediately. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="11.0 27.5 101.5 141.0"
      fill="none"
      stroke="currentColor"
      strokeWidth={11}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cx("block h-6 w-auto", className)}
    >
      <path d={ARC_PATH} />
      <path d={CHECK_PATH} />
    </svg>
  );
}

/** The BoardChief wordmark (the boards list). Rides currentColor so theme toggles apply immediately. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 700 160"
      fill="none"
      role="img"
      aria-label="BoardChief"
      className={cx("block h-5 w-auto", className)}
    >
      <g
        transform="translate(-4.5 -13) scale(0.95)"
        stroke="currentColor"
        strokeWidth={11}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={ARC_PATH} />
        <path d={CHECK_PATH} />
      </g>
      <text
        x={128}
        y={118}
        fill="currentColor"
        fontFamily="Inter, ui-sans-serif, system-ui, sans-serif"
        fontSize={108}
        fontWeight={700}
        letterSpacing={-3}
      >
        BoardChief
      </text>
    </svg>
  );
}
