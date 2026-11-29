/** A yarn berry locator `name@protocol:reference[#selector][::parameters]`. */
export interface BerryLocator {
  readonly name: string;
  /** The protocol without the colon, in lowercase. */
  readonly protocol: string;
  readonly reference: string;
  /** The part after `#` (for git `commit=…`, for `file:`/`exec:` a path). */
  readonly selector: string | undefined;
  /** Parameters after `::` (`locator=`, `hash=`, `version=`). */
  readonly params: URLSearchParams;
  /** Everything after `name@`. */
  readonly raw: string;
}
