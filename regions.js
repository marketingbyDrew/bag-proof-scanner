// Area codes by province/state, used to flag phone numbers that don't belong to the bag's region.
export const REGIONS = {
  // Canada
  ON: ["Ontario", "CA", "226 249 289 343 365 382 416 437 519 548 613 647 683 705 742 753 807 905 942"],
  BC: ["British Columbia", "CA", "236 250 257 604 672 778"],
  AB: ["Alberta", "CA", "368 403 587 780 825"],
  SK: ["Saskatchewan", "CA", "306 474 639"],
  MB: ["Manitoba", "CA", "204 431 584"],
  QC: ["Quebec", "CA", "263 354 367 418 438 450 468 514 579 581 819 873"],
  NB: ["New Brunswick", "CA", "428 506"],
  NS: ["Nova Scotia", "CA", "782 902"],
  PE: ["PEI", "CA", "782 902"],
  NL: ["Newfoundland", "CA", "709 879"],
  YT: ["Yukon", "CA", "867"],
  NT: ["NWT", "CA", "867"],
  NU: ["Nunavut", "CA", "867"],
  // US
  AL: ["Alabama", "US", "205 251 256 334 659 938"],
  AK: ["Alaska", "US", "907"],
  AZ: ["Arizona", "US", "480 520 602 623 928"],
  AR: ["Arkansas", "US", "327 479 501 870"],
  CA: ["California", "US", "209 213 279 310 323 341 350 408 415 424 442 510 530 559 562 619 626 628 650 657 661 669 707 714 747 760 805 818 820 831 840 858 909 916 925 949 951"],
  CO: ["Colorado", "US", "303 719 720 970 983"],
  CT: ["Connecticut", "US", "203 475 860 959"],
  DE: ["Delaware", "US", "302"],
  DC: ["DC", "US", "202 771"],
  FL: ["Florida", "US", "239 305 321 324 352 386 407 448 561 645 656 689 727 754 772 786 813 850 863 904 941 954"],
  GA: ["Georgia", "US", "229 404 470 478 678 706 762 770 912 943"],
  HI: ["Hawaii", "US", "808"],
  ID: ["Idaho", "US", "208 986"],
  IL: ["Illinois", "US", "217 224 309 312 331 447 464 618 630 708 730 773 779 815 847 861 872"],
  IN: ["Indiana", "US", "219 260 317 463 574 765 812 930"],
  IA: ["Iowa", "US", "319 515 563 641 712"],
  KS: ["Kansas", "US", "316 620 785 913"],
  KY: ["Kentucky", "US", "270 364 502 606 859"],
  LA: ["Louisiana", "US", "225 318 337 504 985"],
  ME: ["Maine", "US", "207"],
  MD: ["Maryland", "US", "227 240 301 410 443 667"],
  MA: ["Massachusetts", "US", "339 351 413 508 617 774 781 857 978"],
  MI: ["Michigan", "US", "231 248 269 313 517 586 616 679 734 810 906 947 989"],
  MN: ["Minnesota", "US", "218 320 507 612 651 763 924 952"],
  MS: ["Mississippi", "US", "228 601 662 769"],
  MO: ["Missouri", "US", "235 314 417 557 573 636 660 816 975"],
  MT: ["Montana", "US", "406"],
  NE: ["Nebraska", "US", "308 402 531"],
  NV: ["Nevada", "US", "702 725 775"],
  NH: ["New Hampshire", "US", "603"],
  NJ: ["New Jersey", "US", "201 551 609 640 732 848 856 862 908 973"],
  NM: ["New Mexico", "US", "505 575"],
  NY: ["New York", "US", "212 315 329 332 347 363 516 518 585 607 624 631 646 680 716 718 838 845 914 917 929 934"],
  NC: ["North Carolina", "US", "252 336 472 704 743 828 910 919 980 984"],
  ND: ["North Dakota", "US", "701"],
  OH: ["Ohio", "US", "216 220 234 283 326 330 380 419 436 440 513 567 614 740 937"],
  OK: ["Oklahoma", "US", "405 539 572 580 918"],
  OR: ["Oregon", "US", "458 503 541 971"],
  PA: ["Pennsylvania", "US", "215 223 267 272 412 445 484 570 582 610 717 724 814 835 878"],
  RI: ["Rhode Island", "US", "401"],
  SC: ["South Carolina", "US", "803 821 839 843 854 864"],
  SD: ["South Dakota", "US", "605"],
  TN: ["Tennessee", "US", "423 615 629 731 865 901 931"],
  TX: ["Texas", "US", "210 214 254 281 325 346 361 409 430 432 469 512 682 713 726 737 806 817 830 832 903 915 936 940 945 956 972 979"],
  UT: ["Utah", "US", "385 435 801"],
  VT: ["Vermont", "US", "802"],
  VA: ["Virginia", "US", "276 434 540 571 686 703 757 804 826 948"],
  WA: ["Washington", "US", "206 253 360 425 509 564"],
  WV: ["West Virginia", "US", "304 681"],
  WI: ["Wisconsin", "US", "262 274 353 414 534 608 715 920"],
  WY: ["Wyoming", "US", "307"],
};

export const TOLL_FREE = new Set(["800", "833", "844", "855", "866", "877", "888"]);

const AREA = {};
for (const [code, [name, country, list]] of Object.entries(REGIONS)) {
  for (const a of list.split(" ")) (AREA[a] ||= []).push({ code, name, country });
}

export function areaInfo(ac) {
  return AREA[ac] || [];
}

// BAG-FM-CONC-NH-US-1 -> NH, BAG-FM-PH-ON-6 -> ON, BAG-FD-CHAR-PEI-4 -> PE
export function regionFromCode(bagCode) {
  if (!bagCode) return null;
  const t = bagCode.toUpperCase().split("-");
  const us = t.indexOf("US");
  if (us > 0 && REGIONS[t[us - 1]]) return t[us - 1];
  for (let i = t.length - 1; i >= 0; i--) {
    const k = t[i] === "PEI" ? "PE" : t[i];
    if (REGIONS[k] && REGIONS[k][1] === "CA") return k;
  }
  return null;
}
