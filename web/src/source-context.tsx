/** React context for opening workspace sources in the file preview pane. The
 * default is a no-op so components render fine outside a provider. */
import { createContext, useContext } from "react";

export type SourceOpenFn = (path: string, fragment?: string) => void;

export const SourceOpenContext = createContext<SourceOpenFn>(() => {});

export function useSourceOpen(): SourceOpenFn {
	return useContext(SourceOpenContext);
}
