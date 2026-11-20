/**
  Available sorters.

  `default` mirrors the canonical server-side listing order (directories first,
  case-insensitive name) and is only used by listings that are fully loaded
  client-side.
 */
export default {
  default: (a, b) => {
    if (a.type === "directory" && b.type !== "directory") {return -1;}
    if (a.type !== "directory" && b.type === "directory") {return 1;}

    const aName = (a.name || "").toLowerCase();
    const bName = (b.name || "").toLowerCase();
    if (aName !== bName) {return aName < bName ? -1 : 1;}
    if (a.name !== b.name) {return a.name < b.name ? -1 : 1;}
    if (a.id === b.id) {return 0;}
    return a.id < b.id ? -1 : 1;
  },
};
