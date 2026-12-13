// Two viewports onto the same scene, drawn with the shared SVG primitives.
function Landscape({ portrait = false }: { portrait?: boolean }) {
  return (
    <svg
      width="100%"
      height="100%"
      viewBox={portrait ? '188 0 150 300' : '0 0 500 300'}
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <rect width="500" height="300" fill="#ffe4c9" />
      <circle cx="267" cy="120" r="79" fill="#ff674d" />
      <path
        fill="#fff6e8"
        d="M0 76h55l10-7h32l14 7h45l13 4H0zm300 18h36l11-5h29l11-9h54l16 7h43v11H300zm-185 14h75l30 3H105z"
      />
      <path
        d="m107 48 7 3 6-6m10 13 4 2 4-4m216-18 7 3 7-6"
        fill="none"
        stroke="#162649"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M0 105 76 121 147 94 222 144 243 140 290 161 367 117 390 126 447 100 500 112V220H0Z"
        fill="#de9685"
      />
      <path
        d="M0 113 61 96 167 149 216 158 265 180 318 153 341 151 431 106 500 94V210H0Z"
        fill="#816c83"
      />
      <path d="M0 129 58 112 125 158 193 171 236 194H500V300H0Z" fill="#424d72" />
      <path d="M0 190H500V300H0Z" fill="#ffab7f" />
      <path
        d="M264 191h23l13 3h-64l20 3h43l-6 3h-21l37 4-66 1 20 2-23 3 64 2-27 4 43 4-86 1 18-3-27-6 13-6-14-5 29-3-12-5zM122 246h130l-27 3h-64zm107-12h98l-27 3h-77z"
        fill="#fff1d5"
      />
      <path
        d="M500 108 434 125 393 153 345 164 296 188 343 198 377 204 306 225 500 216Z"
        fill="#344064"
      />
      <path d="M0 147 95 175 142 196 235 212 175 219 80 221 0 249Z" fill="#202e51" />
      <path
        d="M500 159 460 174 424 206 341 227 300 251 237 266 280 269 185 300H500Z"
        fill="#111d38"
      />
      <path d="M0 210 52 217 116 246 170 261 203 283 239 300H0Z" fill="#101a32" />
      <path d="M0 241 82 267 125 294 171 300H0zm500-17-44 12-50 33-91 31h185z" fill="#283456" />
    </svg>
  )
}

export function Devices() {
  return (
    <div className="devices" aria-hidden="true">
      <div className="browser-frame">
        <div className="browser-bar">
          <span />
          <span />
          <span />
        </div>
        <Landscape />
      </div>
      <div className="phone-frame">
        <Landscape portrait />
        <div className="phone-camera" />
      </div>
    </div>
  )
}
