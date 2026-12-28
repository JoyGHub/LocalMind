import { Component, Element, h, Prop, State } from '@stencil/core';
import { Map, Marker } from 'maplibre-gl';
import { createPlacesMap, focusMapPlace, formatDistance, MapPlace, MapWidgetData } from '../../../utils/utility';

@Component({
  tag: 'localmind-map',
  styleUrl: 'localmind-map.css',
  shadow: true,
})
export class LocalMindMap {
  @Element() el!: HTMLElement;
  @Prop() mapData!: MapWidgetData;
  @State() selectedPlaceIndex: number | null = null;

  mapInstance?: Map;
  placeMarkers: Marker[] = [];

  componentDidLoad() {
    this.initializeMap();
  }

  disconnectedCallback() {
    this.placeMarkers.forEach(marker => marker.remove());
    this.placeMarkers = [];
    this.mapInstance?.remove();
    this.mapInstance = undefined;
  }

  initializeMap() {
    const container = this.el.shadowRoot?.querySelector<HTMLElement>('.map-container');
    if (!container || !this.mapData) return;
    const createdMap = createPlacesMap(container, this.mapData);
    this.mapInstance = createdMap.map;
    this.placeMarkers = createdMap.placeMarkers;
  }

  focusPlace(place: MapPlace, index: number) {
    this.selectedPlaceIndex = index;
    if (!this.mapInstance) return;
    focusMapPlace(this.mapInstance, this.placeMarkers[index], place);
  }

  renderPlace(place: MapPlace, index: number) {
    const distance = formatDistance(this.mapData.userLocation, place);
    const isSelected = this.selectedPlaceIndex === index;

    return (
      <div class={{ 'place-card': true, 'is-selected': isSelected }}>
        <button class="place-card-button" type="button" onClick={() => this.focusPlace(place, index)}>
          <div class="place-heading">
            <span class="place-number">{index + 1}</span>
            <span class="place-name">{place.name}</span>
            {distance && <span class="place-distance">{distance}</span>}
          </div>
          <div class="place-meta">
            {place.category && <span class="place-category">{place.category}</span>}
            {place.note && <div class="place-note">{place.note}</div>}
            {place.address && <div class="place-address">{place.address}</div>}
            {place.opening_hours && <div class="place-hours">Hours: {place.opening_hours}</div>}
          </div>
        </button>
      </div>
    );
  }

  render() {
    const hasPlaces = this.mapData.places.length > 0;
    const hasHeader = Boolean(this.mapData.title || this.mapData.subtitle);
    const placeCountLabel = `${this.mapData.places.length} ${this.mapData.places.length === 1 ? 'place' : 'places'}`;

    return (
      <section class={{ 'map-widget': true, 'has-places': hasPlaces }} aria-label={this.mapData.title || 'Map and places'}>
        <link rel="stylesheet" href="/assets/maplibre-gl.css" />
        {hasHeader && (
          <header class="map-header">
            <div class="map-header-text">
              {this.mapData.title && <div class="map-title">{this.mapData.title}</div>}
              {this.mapData.subtitle && <div class="map-subtitle">{this.mapData.subtitle}</div>}
            </div>
            {hasPlaces && <span class="map-count-badge">{placeCountLabel}</span>}
          </header>
        )}
        <div class="map-container" aria-label="Interactive map"></div>
        {hasPlaces && <div class="places-list">{this.mapData.places.map((place, index) => this.renderPlace(place, index))}</div>}
      </section>
    );
  }
}
