/** Rows of `tunnel-roof.png` used: the cap course + beam, and the hanging rock
 *  below the tall masonry band. Together with `tunnelTopY()` they keep the
 *  enclosure under the 640px mouth's mound (peak ~= 490 above the rail) and the
 *  rock tips where they were (200 above the rail, clear of the crew). */
export const TUNNEL_CAP = { sourceY: 20, height: 70 } as const;
export const TUNNEL_ROCK = { sourceY: 340, height: 180 } as const;

export const TUNNEL_WALL_HEIGHT = 720;
export const TUNNEL_VISIBLE_HEIGHT = TUNNEL_CAP.height + TUNNEL_ROCK.height + 200;
