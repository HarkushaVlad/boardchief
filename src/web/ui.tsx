// BoardUI's buttons wired to the router, so in-app links keep client-side navigation.
import type { ComponentProps } from "react";
import { useHref, useLinkClickHandler } from "react-router";
import { ButtonLink } from "@/components/base/buttons/button";

type ButtonLinkProps = ComponentProps<typeof ButtonLink>;

/** A BoardUI ButtonLink that navigates inside the app. */
export function RouteButton({ to, ...props }: Omit<ButtonLinkProps, "href" | "onClick"> & { to: string }) {
  const href = useHref(to);
  const onClick = useLinkClickHandler(to);
  return <ButtonLink {...(props as ButtonLinkProps)} href={href} onClick={onClick} />;
}
