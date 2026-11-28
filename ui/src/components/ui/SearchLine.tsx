import { Text } from "ink";

import { theme } from "../../theme";
import { safeText } from "./layout";

/**
 * The line a list is filtered from. With no title above a list, the
 * placeholder is what says what is being chosen.
 */
export function SearchLine({ value, placeholder }: { value: string; placeholder: string }) {
  return (
    <Text wrap="truncate-start" color={theme.hi}>
      {safeText(value)}
      <Text color={theme.acc}>█</Text>
      {value ? null : <Text color={theme.faint}> {placeholder}</Text>}
    </Text>
  );
}
