import type { FeatureCollection } from 'geojson';
import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { useEffect, useRef } from 'react';
import type { Order, Position, Rider } from './api';
import { STATUS_COLORS } from './colors';

// Otherwise the library would look for its worker next to our own bundled file.
maplibregl.setWorkerUrl(workerUrl);

const STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    streets: {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      maxzoom: 19,
      attribution: '© OpenStreetMap contributors',
    },
  },
  layers: [{ id: 'streets', type: 'raster', source: 'streets' }],
};

interface Point {
  position: Position;
  color: string;
  id: string;
}

const toFeatures = (points: Point[]): FeatureCollection => ({
  type: 'FeatureCollection',
  features: points.map(({ id, color, position: { lat, lng } }) => ({
    type: 'Feature',
    properties: { id, color },
    geometry: { type: 'Point', coordinates: [lng, lat] },
  })),
});

export const riderColor = ({ active_orders: load, capacity }: Rider) =>
  load === 0 ? '#16a34a' : load < capacity ? '#d97706' : '#dc2626';

interface Props {
  riders: Rider[];
  orders: Order[];
  selected?: Order;
  onSelect: (orderId: string) => void;
}

/** Riders are round points with a white border. Restaurants of open orders are smaller points. */
export function LiveMap({ riders, orders, selected, onSelect }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map>(undefined);
  const hasFitted = useRef(false);
  const select = useRef(onSelect);
  select.current = onSelect;
  const latest = useRef<() => void>(() => undefined);

  latest.current = () => {
    const source = (name: string) => map.current?.getSource<maplibregl.GeoJSONSource>(name);
    const riderPoints = riders.flatMap((rider) =>
      rider.lat === null || rider.lng === null
        ? []
        : [
            {
              id: rider.id,
              color: riderColor(rider),
              position: { lat: rider.lat, lng: rider.lng },
            },
          ],
    );
    const orderPoints = orders.map(({ id, status, pickup }) => ({
      id,
      color: STATUS_COLORS[status],
      position: pickup,
    }));
    void source('riders')?.setData(toFeatures(riderPoints));
    void source('orders')?.setData(toFeatures(orderPoints));

    const points = [...riderPoints, ...orderPoints];
    if (hasFitted.current || points.length === 0 || !source('riders')) return;
    hasFitted.current = true;
    // Around the first point: a test elsewhere in the world would otherwise make the city tiny.
    const { lat, lng } = points[0]!.position;
    map.current?.jumpTo({ center: [lng, lat], zoom: 12 });
  };

  useEffect(() => {
    const created = new maplibregl.Map({
      container: container.current!,
      style: STYLE,
      center: [77.209, 28.6139],
      zoom: 11,
    });
    map.current = created;
    created.addControl(new maplibregl.NavigationControl({ showCompass: false }));
    created.on('load', () => {
      for (const [name, radius, border] of [
        ['orders', 5, '#1c1917'],
        ['riders', 7, '#ffffff'],
      ] as const) {
        created.addSource(name, { type: 'geojson', data: toFeatures([]) });
        created.addLayer({
          id: name,
          type: 'circle',
          source: name,
          paint: {
            'circle-radius': radius,
            'circle-color': ['get', 'color'],
            'circle-stroke-color': border,
            'circle-stroke-width': name === 'riders' ? 2 : 1,
          },
        });
      }
      created.on('click', 'orders', ({ features }) => {
        const id = (features?.[0]?.properties as { id?: string } | undefined)?.id;
        if (id) select.current(id);
      });
      latest.current();
    });
    return () => created.remove();
  }, []);

  useEffect(() => latest.current(), [riders, orders]);

  useEffect(() => {
    if (!selected) return;
    const { pickup } = selected;
    map.current?.easeTo({ center: [pickup.lng, pickup.lat], zoom: 14 });
    // Only when another order is chosen, not after every reading.
  }, [selected?.id]);

  return <div ref={container} className="h-full w-full" aria-label="Map of riders and orders" />;
}
