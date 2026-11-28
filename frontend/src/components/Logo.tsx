export function KiranaLogo({ size = 36 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="40" height="40" rx="10" fill="#14532D" />
      {/* Storefront Awning */}
      <path
        d="M8 14.5C8 12.8 9.3 11.5 11 11.5H29C30.7 11.5 32 12.8 32 14.5V17.5C32 18.9 30.9 20 29.5 20C28.1 20 27 18.9 27 17.5C27 18.9 25.9 20 24.5 20C23.1 20 22 18.9 22 17.5C22 18.9 20.9 20 19.5 20C18.1 20 17 18.9 17 17.5C17 18.9 15.9 20 14.5 20C13.1 20 12 18.9 12 17.5C12 18.9 10.9 20 9.5 20C8.7 20 8 19.3 8 18.5V14.5Z"
        fill="#F7F8F2"
      />
      {/* Storefront Base & Voice Wave Bars */}
      <rect x="10" y="21.5" width="20" height="9.5" rx="2" fill="#15803D" stroke="#F7F8F2" strokeWidth="1.5" />
      <rect x="14.5" y="24.5" width="2" height="3.5" rx="1" fill="#F7F8F2" />
      <rect x="19" y="23" width="2" height="6.5" rx="1" fill="#F7F8F2" />
      <rect x="23.5" y="24.5" width="2" height="3.5" rx="1" fill="#F7F8F2" />
    </svg>
  );
}
