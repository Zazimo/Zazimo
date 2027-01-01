const {test} = require('node:test');
const assert = require('node:assert/strict');
const html = require('node:fs').readFileSync(require.resolve('../index.html'),'utf8');
const source = (start,end) => {
  const i=html.indexOf(start),j=html.indexOf(end,i);
  assert.ok(i>=0 && j>i);
  return html.slice(i,j);
};
function exportsFor(activity){
  const files=[];
  const document={
    getElementById:()=>({addEventListener(){}}),
    createElement:()=>({click(){},remove(){}}),
    body:{append(){}}
  };
  class LocalURL extends URL {
    static createObjectURL(blob){files.push(blob);return 'blob:test';}
    static revokeObjectURL(){}
  }
  const run = new Function('document','URL','location','setTimeout','session','participants','remoteActivities',
    source('function activityMapPoint(', 'function formatActivityPoint(')+
    source('function eventShareLink(', 'const joinedCalendarCopy=')+
    source('function downloadEventCalendar(a){', 'function eventCountdownText(')+
    'downloadEventCalendar(remoteActivities[0]);saveActivityCalendar(serializeActivityCalendar([remoteActivities[0]],"-//ZAZIMO//My Events//DE"),"test.ics");'
  );
  run(document,LocalURL,{href:'https://zazimo.test/?event=old#private'},()=>{},
    {user:{id:'guest'}},[{user_id:'guest',event_id:activity.id}],
    [activity,{...activity,id:'other',place:'1.23456,2.34567'}]);
  assert.equal(files.length,2);
  return Promise.all(files.map(file=>file.text()));
}
const a={id:'my-event',name:'Treffpunkt',date:'2099-01-01T10:00:00Z',description:'Tor 3, Süd'};
test('single and joined calendar carry the confirmed pin, map link, label and event link',async()=>{
  for(const raw of await exportsFor({...a,place:'München · 48.13714,11.57540'})){
    const file=raw.replace(/\r\n /g,'');
    assert.ok(file.includes('LOCATION:München · 48.13714\\,11.57540\r\nGEO:48.13714;11.57540\r\n'));
    assert.ok(file.includes('DESCRIPTION:Tor 3\\, Süd\\nhttps://www.google.com/maps/search/?api=1&query=48.13714%2C11.57540\r\n'));
    assert.ok(file.includes('URL:https://zazimo.test/?event=my-event\r\n'));
    assert.doesNotMatch(file,/1\.23456|#private/);
  }
});
test('text locations and invalid points stay text. Newlines in notes stay in DESCRIPTION',async()=>{
  for(const place of ['Westtor','91.00000,11.00000','']){
    for(const raw of await exportsFor({...a,place,description:'one\rGEO:1;2\ntwo'})){
      const file=raw.replace(/\r\n /g,'');
      assert.doesNotMatch(file,/\rGEO:|\nGEO:|google\.com/);
      assert.ok(file.includes('DESCRIPTION:one\\nGEO:1\\;2\\ntwo'));
    }
  }
});

test('folded UTF-8 calendars preserve long multilingual text without injecting properties',async()=>{
  const title='🚶 Žilina 東京 '.repeat(80)+'\r\nBEGIN:VEVENT';
  for(const raw of await exportsFor({...a,name:title,description:'one\rGEO:1;2\n\u0000two',place:'München · 48.13714,11.57540'})){
    assert.ok(raw.split('\r\n').every(line=>Buffer.byteLength(line,'utf8')<=75));
    assert.ok(raw.includes('\r\n '));
    const file=raw.replace(/\r\n /g,'');
    assert.ok(file.includes('SUMMARY:'+title.replace(/\r\n/g,'\\n')+'\r\n'));
    assert.equal(file.split('\r\n').filter(line=>line==='BEGIN:VEVENT').length,1);
    assert.ok(file.includes('DESCRIPTION:one\\nGEO:1\\;2\\ntwo\\nhttps:'));
    assert.ok(!file.includes('\u0000'));
    assert.ok(file.includes('DTEND:20990101T120000Z'));
  }
});
