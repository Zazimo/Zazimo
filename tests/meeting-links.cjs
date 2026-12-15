const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const source = html.slice(html.indexOf("function parseGoogleMeetingLink("), html.indexOf("function showMeetingDirections("));
const parse = new Function(source + "\nreturn parseGoogleMeetingLink;")();
let count = 0;
function valid(input, expected) {
  const result = parse(input);
  assert.deepEqual(result, {url: input, label: "", destination: "", placeId: "", ...expected}, input);
  assert.deepEqual(parse(result.url), result, "Stored link should parse consistently: " + input);
  count++;
}

valid("https://maps.app.goo.gl/hcZUV7JFtaT6wU81A?g_st=ic#share", {url: "https://maps.app.goo.gl/hcZUV7JFtaT6wU81A"});
valid("https://goo.gl/maps/HmV8ST?utm_source=maps", {url: "https://goo.gl/maps/HmV8ST"});
const pin = "https://www.google.sk/maps/place/Bratislavsk%C3%BD+hrad/@48.123,17.111,15z/data=!4m6!3m5!1s0x123!8m2!3d48.14215!4d17.10022!16s%2Fg%2F123";
valid(pin + "?entry=ttu&g_ep=abc", {url: pin, label: "Bratislavský hrad", destination: "48.14215,17.10022"});
valid("https://www.google.com/maps/place/Station/@48.123,17.111,16z/data=!4m2!1s0x123", {label:"Station"});
valid("https://google.co.uk/maps/place/A%2BB%20Cafe/", {label:"A+B Cafe"});
valid("https://maps.google.com/maps/place/Place/data=%213d-45.26%214d-73.009", {label:"Place", destination:"-45.26,-73.009"});
valid("https://google.at/maps/place/-45.2,170.1000/@12,90,9z", {label:"-45.2,170.1000", destination:"-45.2,170.1000"});
valid("https://google.de/maps/place/Station/data=!3d1!4d2!3d2!4d3", {label:"Station"});
valid("https://google.de/maps/search/?api=1&query=M%C3%BCnchen+Hbf&query_place_id=ChIJab-CD_12", {label:"München Hbf", placeId:"ChIJab-CD_12"});
valid("https://www.google.cz/maps/search/?api=1&query=50.01%2C14.55", {label:"50.01,14.55", destination:"50.01,14.55"});
valid("https://maps.google.com/?q=48.2,%2017.2&ll=15,18", {url:"https://maps.google.com/?q=48.2%2C+17.2", label:"48.2,17.2", destination:"48.2,17.2"});
valid("https://maps.google.com/?q=place_id:ChIJab-CD_12", {url:"https://maps.google.com/?q=place_id%3AChIJab-CD_12", placeId:"ChIJab-CD_12"});
valid("https://www.google.com/maps?q=Ferry+Pier", {label:"Ferry Pier"});
valid("https://google.com/maps/dir/?api=1&origin=My+Home&destination=Town+Hall&destination_place_id=ChIJa-1_2&waypoints=My+Work", {url:"https://google.com/maps/dir/?api=1&destination=Town+Hall&destination_place_id=ChIJa-1_2", label:"Town Hall", placeId:"ChIJa-1_2"});
valid("https://www.google.com/maps/dir/?api=1&origin=40,10&destination=-90,180", {url:"https://www.google.com/maps/dir/?api=1&destination=-90%2C180", label:"-90,180", destination:"-90,180"});
valid("https://maps.google.com/?q=Train+Station&q_place_id=ignore", {url:"https://maps.google.com/?q=Train+Station", label:"Train Station"});
valid("https://www.google.com.cy/maps/search/?query=Hall&query_place_id=not%20a%20place%20id", {url:"https://www.google.com.cy/maps/search/?api=1&query=Hall", label:"Hall"});
for (const input of [
  null, {}, 31, "", "javascript:alert(42)", "http://www.google.com/maps/place/Venue",
  "https://www.google.com/maps/place/"+"a".repeat(2048), "https://x@www.google.com/maps/place/A",
  "https://:@maps.app.goo.gl/abc", "https://maps.google.com:443/?q=abc", "https://goo.gl:9090/maps/abc",
  "https://maps.app.goo.gl.evil.com/ABC", "https://google.com.example.org/maps/place/Venue",
  "https://www.google.example/maps/place/Venue", "https://www.google.com\\@other.com/maps/place/Test",
  "https://evil.com/?q=abc", "https://google.com/?q=abc", "https://www.google.com/search?q=abc",
  "https://google.com/maps/redirect?q=abc", "https://maps.app.goo.gl/", "https://goo.gl/notmaps/abc",
  "https://maps.app.goo.gl/abc/xyz", "https://www.google.com/maps/dir/?api=1&origin=Home",
  "https://www.google.com/maps/dir/?destination=x&destination=y", "https://google.com/maps/place/",
  "https://google.com/maps/place/@48.3,17.1,14z", "https://google.com/maps/@48.3,17.1,14z",
  "https://www.google.com/maps/place/Place/data=!3d91!4d33", "https://www.google.sk/maps/place/91,30",
  "https://maps.google.com/?q=-90.01,10", "https://maps.google.com/?q=42,181",
  "https://google.com/maps/dir/?destination=44,-180.0001", "https://google.com/maps/place/%ZZ",
  "https://maps.google.com/?q=Venue%0D%0AOther", "https://maps.app.goo.gl/abc https://goo.gl/maps/abc"
]) {
  assert.equal(parse(input), null, String(input));
  count++;
}
console.log(count + " Google Maps link fixtures passed");
const {meetingPlace,meetingSearch,meetingDirections} = new Function(
  source + "\nreturn {meetingPlace,meetingSearch,meetingDirections};"
)();
const saved = 'Tor 2\n' + pin;
assert.equal(meetingPlace(saved).name,'Tor 2');
assert.equal(new URL(meetingDirections(saved)).searchParams.get('destination'),'48.14215,17.10022');
const chosen = meetingSearch('München & Umgebung', 'ChIJMock123');
const itinerary = new URL(meetingDirections('Tor 2\n' + chosen));
assert.equal(itinerary.searchParams.get('destination_place_id'), 'ChIJMock123');
assert.equal(itinerary.searchParams.get('destination'), 'Tor 2');
assert.equal(meetingDirections('Station\nhttps://maps.app.goo.gl/abc?g_st=ic'), 'https://maps.app.goo.gl/abc');
assert.equal(meetingDirections(''), '');
assert.equal(new URL(meetingDirections('München Süd')).searchParams.get('destination'), 'München Süd');
assert.equal(new URL(meetingDirections('Station\nhttps://example.invalid')).origin, 'https://www.google.com');
console.log('Meeting point labels, place IDs and pin routing passed');
