/** Derive the lens slope from the actual panel bounds. One definition can
 * serve differently sized backdrops without measuring them on scroll. */
export function GlassLens({ id = "omnyo-glass-edge" }: { id?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="0"
      height="0"
      className="pointer-events-none absolute"
    >
      <defs>
        <filter
          id={id}
          x="0"
          y="0"
          width="100%"
          height="100%"
          colorInterpolationFilters="sRGB"
        >
          <feFlood floodColor="#fff" result="box" />
          <feGaussianBlur
            in="box"
            stdDeviation="8"
            edgeMode="none"
            result="depth"
          />
          <feComponentTransfer in="depth" result="height">
            <feFuncA
              type="table"
              tableValues="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.0437 0.0864 0.1281 0.1689 0.2087 0.2476 0.2857 0.3228 0.3591 0.3945 0.4291 0.4628 0.4957 0.5277 0.5589 0.5892 0.6186 0.6471 0.6748 0.7015 0.7273 0.7521 0.7759 0.7986 0.8202 0.8407 0.86 0.8779 0.8945 0.9096 0.9234 0.936 0.9472 0.9573 0.966 0.9737 0.9802 0.9858 0.9902 0.9937 0.9964 0.9981 0.9992 0.9998 1 1 1 1 1 1"
            />
          </feComponentTransfer>
          <feOffset in="height" dx="-1" result="east" />
          <feOffset in="height" dy="-1" result="south" />
          <feComposite
            in="east"
            in2="height"
            operator="arithmetic"
            k2="1"
            k3="-1"
            k4="0.5"
            result="across"
          />
          <feComposite
            in="south"
            in2="height"
            operator="arithmetic"
            k2="1"
            k3="-1"
            k4="0.5"
            result="down"
          />
          <feColorMatrix
            in="across"
            type="matrix"
            values="0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1"
            result="x"
          />
          <feColorMatrix
            in="down"
            type="matrix"
            values="0 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 1"
            result="y"
          />
          <feComposite
            in="x"
            in2="y"
            operator="arithmetic"
            k2="1"
            k3="1"
            result="map"
          />
          <feDisplacementMap
            in="SourceGraphic"
            in2="map"
            scale="27.25"
            xChannelSelector="R"
            yChannelSelector="G"
            result="r"
          />
          <feDisplacementMap
            in="SourceGraphic"
            in2="map"
            scale="30.8"
            xChannelSelector="R"
            yChannelSelector="G"
            result="gb"
          />
          <feColorMatrix
            in="r"
            type="matrix"
            values="1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1"
            result="red"
          />
          <feColorMatrix
            in="gb"
            type="matrix"
            values="0 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 0 1"
            result="cyan"
          />
          <feComposite
            in="red"
            in2="cyan"
            operator="arithmetic"
            k2="1"
            k3="1"
            result="split"
          />
          <feComposite in="split" in2="gb" operator="in" />
        </filter>
      </defs>
    </svg>
  );
}
