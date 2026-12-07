import type { ComponentProps } from "react";

import { Input as BaseInput } from "@base-ui/react/input";

import { cn } from "@/shared/utils";

import styles from "./Input.module.css";

export type InputProps = {
    /** Styles the input element. */
    className?: string | undefined;
} & BaseInputProps;

type BaseInputProps = Omit<ComponentProps<typeof BaseInput>, "className">;

/**
 * A text input built on Base UI Input. Wrap it in Field for a visible label,
 * description and validation message; Field also supplies `aria-invalid` and
 * the described-by relationship.
 */
export function Input({ className, ...props }: InputProps) {
    return <BaseInput {...props} className={cn(styles.input, className)} data-slot="input" />;
}
