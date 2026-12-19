import { useEffect, useRef } from 'react';
import L from 'leaflet';

interface LocationPickerMapProps {
  latitude: number | null;
  longitude: number | null;
  isApproximate?: boolean;
  onSelectLocation: (lat: number, lng: number, method: 'manual_pin') => void;
}

const INDIA_CENTER: [number, number] = [22.5, 79.0];

function createPinIcon() {
  return L.divIcon({
    className: 'hsc-facility-pin',
    html: `<div style="width:26px;height:26px;border-radius:9999px;background:#0f766e;border:3px solid #ffffff;box-shadow:0 2px 6px rgba(15,23,42,0.45);display:flex;align-items:center;justify-content:center;">
      <div style="width:6px;height:6px;border-radius:9999px;background:#ffffff;"></div>
    </div>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });
}

export function LocationPickerMap({
  latitude,
  longitude,
  isApproximate = false,
  onSelectLocation,
}: LocationPickerMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const onSelectRef = useRef(onSelectLocation);
  onSelectRef.current = onSelectLocation;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: INDIA_CENTER,
      zoom: 4,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      onSelectRef.current(
        Number(e.latlng.lat.toFixed(6)),
        Number(e.latlng.lng.toFixed(6)),
        'manual_pin'
      );
    });

    mapRef.current = map;

    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (latitude === null || longitude === null) {
      if (markerRef.current) {
        markerRef.current.remove();
        markerRef.current = null;
      }
      map.setView(INDIA_CENTER, 4);
      return;
    }

    const targetLatLng: [number, number] = [latitude, longitude];

    if (!markerRef.current) {
      const marker = L.marker(targetLatLng, {
        draggable: true,
        icon: createPinIcon(),
      }).addTo(map);

      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        onSelectRef.current(
          Number(pos.lat.toFixed(6)),
          Number(pos.lng.toFixed(6)),
          'manual_pin'
        );
      });

      markerRef.current = marker;
    } else {
      markerRef.current.setLatLng(targetLatLng);
    }

    const targetZoom = isApproximate ? Math.max(map.getZoom(), 12) : Math.max(map.getZoom(), 15);
    map.setView(targetLatLng, targetZoom);
  }, [latitude, longitude, isApproximate]);

  return (
    <div className="overflow-hidden rounded-lg border border-slate-300 bg-slate-100">
      <div
        ref={containerRef}
        className="h-72 w-full sm:h-80"
        aria-label="Interactive facility location map of India. Click to place or drag the facility marker."
      />
    </div>
  );
}
