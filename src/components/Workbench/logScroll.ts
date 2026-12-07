export function requestCurrentScrollTop(): number | undefined {
  let current: number | undefined;
  window.dispatchEvent(
    new CustomEvent("podecho://get-scroll-top", {
      detail: (value: number) => {
        current = value;
      },
    }),
  );
  return current;
}
