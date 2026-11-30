// A snapshot link id is half of what opens it. Logs and traces keep its first 6 characters, as the API's logs do:
// enough to tell links apart. It appears in the print page's path (/s/<id>/print/...) and in the API paths the print
// page calls (/api/snapshots/<id>/...).
const LINK_ID = /(\/(?:s|api\/snapshots)\/[A-Za-z0-9_-]{0,6})[A-Za-z0-9_-]*/g;

/** `text` (a URL, a path or an error message) with every snapshot link id cut to its first 6 characters. */
export const redactLinks = (text: string): string => text.replace(LINK_ID, '$1…');
