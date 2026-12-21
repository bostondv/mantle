/**
 * Uncaught page errors that are browser notices, not app bugs. Every other uncaught error still fails the test.
 *
 * "ResizeObserver loop completed with undelivered notifications" is reported by Chrome (the frame's Chrome 113 WebView
 * too) when a ResizeObserver callback changes the size of an element it observes within the same frame. The browser
 * finishes the layout and the app keeps working. Only add a message here when it is a notice of that kind.
 */
const BENIGN_PAGE_ERRORS = [/^ResizeObserver loop (completed with undelivered notifications|limit exceeded)/];

export const isBenignPageError = (message: string): boolean => BENIGN_PAGE_ERRORS.some((re) => re.test(message));
