package com.clinicmanagement;

import static org.assertj.core.api.Assertions.*;
import com.clinicmanagement.config.PaymentConfiguration;
import com.clinicmanagement.payment.*;
import com.sun.net.httpserver.HttpServer;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import java.util.concurrent.atomic.*;
import org.junit.jupiter.api.*;
import org.springframework.mock.env.MockEnvironment;
import tools.jackson.databind.json.JsonMapper;
import vn.payos.PayOS;
import vn.payos.core.ClientOptions;
import vn.payos.crypto.CryptoProviderImpl;

class PayOSPaymentProviderTest {
    private static final String KEY="synthetic-payos-fixture-checksum";
    private final JsonMapper mapper=JsonMapper.builder().build();
    private HttpServer server;
    private PayOSPaymentProvider provider;
    private final List<String> calls=new ArrayList<>();
    private final AtomicReference<Map<String,Object>> payload=new AtomicReference<>();
    private final AtomicInteger httpStatus=new AtomicInteger(200);
    private final AtomicBoolean tamper=new AtomicBoolean();
    @BeforeEach void setup() throws Exception {
        server=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/",exchange->{
            calls.add(exchange.getRequestMethod()+" "+exchange.getRequestURI().getPath());
            byte[] request=exchange.getRequestBody().readAllBytes();
            if(request.length>0 && exchange.getRequestURI().getPath().equals("/v2/payment-requests")) {
                var body=mapper.readTree(request);
                var signed=mapper.convertValue(body,Map.class);
                assertThat(body.path("signature").asText()).isEqualTo(new CryptoProviderImpl().createSignatureOfPaymentRequest(signed,KEY));
                assertThat(body.path("description").asText().length()).isLessThanOrEqualTo(9);
                assertThat(body.path("expiredAt").asLong()).isEqualTo(1800000600L);
            }
            var data=payload.get();String signature=new CryptoProviderImpl().createSignatureFromObj(data,KEY);
            byte[] response=mapper.writeValueAsBytes(Map.of("code",httpStatus.get()==200?"00":"101","desc","Synthetic","data",data,"signature",tamper.get()?"0".repeat(64):signature));
            exchange.getResponseHeaders().set("Content-Type","application/json");exchange.getResponseHeaders().set("Retry-After","600");exchange.sendResponseHeaders(httpStatus.get(),response.length);exchange.getResponseBody().write(response);exchange.close();
        });server.start();
        var sdk=new PayOS(ClientOptions.builder().clientId("synthetic-client").apiKey("synthetic-api").checksumKey(KEY)
                .baseURL("http://127.0.0.1:"+server.getAddress().getPort()).httpClient(PayOSPaymentProvider.transport()).maxRetries(0).timeoutMs(500).build());
        provider=new PayOSPaymentProvider(sdk,"synthetic-channel",KEY,"https://example.invalid/return","https://example.invalid/cancel",mapper);
        payload.set(new LinkedHashMap<>(Map.of("orderCode",100001L,"amount",50000L,"paymentLinkId","fixture-link","currency","VND","status","PENDING","qrCode","synthetic-qr","checkoutUrl","https://example.invalid/checkout")));
    }
    @AfterEach void cleanup() {server.stop(0);}
    @Test void createSignsRequestAndVerifiesResponse() {
        var link=provider.create(100001,50000,Instant.ofEpochSecond(1800000600));
        assertThat(link.id()).isEqualTo("fixture-link");assertThat(link.amount()).isEqualTo(50000);assertThat(calls).containsExactly("POST /v2/payment-requests");
    }
    @Test void getAndCancelUseOrderCodeAndSignedResponse() {
        payload.set(new LinkedHashMap<>(Map.of("id","fixture-link","orderCode",100001L,"amount",50000L,"amountPaid",50000L,"amountRemaining",0,"status","PAID","createdAt","2027-01-15T08:00:00Z","transactions",List.of(Map.of("reference","fixture-ref","amount",50000L,"accountNumber","00000000","description","Synthetic","transactionDateTime","2027-01-15 15:00:00")))));
        var link=provider.get(100001);assertThat(link.transfers()).hasSize(1);assertThat(link.transfers().getFirst().at()).isEqualTo(Instant.parse("2027-01-15T08:00:00Z"));
        provider.cancel(100001);assertThat(calls).containsExactly("GET /v2/payment-requests/100001","POST /v2/payment-requests/100001/cancel");
    }
    @Test void invalidResponseSignatureFailsClosed() {
        tamper.set(true);assertThatThrownBy(()->provider.create(100001,50000,Instant.ofEpochSecond(1800000600))).isInstanceOf(PaymentProvider.Unavailable.class);
    }
    @Test void rateLimitIsNotRetriedInsideSdk() {
        httpStatus.set(429);assertThatThrownBy(()->provider.create(100001,50000,Instant.ofEpochSecond(1800000600))).isInstanceOfSatisfying(PaymentProvider.Unavailable.class,e->assertThat(e.retryAfterSeconds()).isEqualTo(600));assertThat(calls).hasSize(1);
    }
    @Test void unsigned404AndOtherFailuresCannotAuthorizeAnotherCreate() {
        httpStatus.set(404);assertThatThrownBy(()->provider.get(100001)).isInstanceOf(PaymentProvider.Unavailable.class);httpStatus.set(401);assertThatThrownBy(()->provider.get(100001)).isInstanceOf(PaymentProvider.Unavailable.class);
    }
    @Test void limitsRejectWithoutNetworkOrPrecisionLoss() {
        assertThatThrownBy(()->provider.create(100001,Long.MAX_VALUE,Instant.ofEpochSecond(1800000600))).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(()->provider.validate(50000,Instant.ofEpochSecond(2147483648L))).isInstanceOf(IllegalArgumentException.class);assertThat(calls).isEmpty();
    }
    @Test void webhookUsesAllSignedFieldsAndIgnoresUnsignedOuterFields() {
        var data=new LinkedHashMap<String,Object>(Map.of("orderCode",100001L,"amount",50000L,"paymentLinkId","fixture-link","reference","fixture-ref","currency","VND","code","00","transactionDateTime","2027-01-15 15:00:00","newSignedField","must-be-verified"));
        String signature=new CryptoProviderImpl().createSignatureFromObj(data,KEY);
        var body=new LinkedHashMap<String,Object>(Map.of("data",data,"signature",signature,"success",false,"code","99"));
        assertThat(provider.verify(mapper.writeValueAsBytes(body)).amount()).isEqualTo(50000);
        data.put("newSignedField","tampered");assertThatThrownBy(()->provider.verify(mapper.writeValueAsBytes(body))).isInstanceOf(com.clinicmanagement.exception.ManagementException.class);
        assertThat(calls).isEmpty();
    }
    @Test void officialWebhookShapeMatchesSyntheticKnownSignature() {
        var data=new LinkedHashMap<String,Object>();
        data.put("orderCode",123);data.put("amount",3000);data.put("description","VQRIO123");data.put("accountNumber","12345678");data.put("reference","TF230204212323");data.put("transactionDateTime","2023-02-04 18:25:00");data.put("currency","VND");data.put("paymentLinkId","124c33293c43417ab7879e14c8d9eb18");data.put("code","00");data.put("desc","Thành công");
        for(String field:List.of("counterAccountBankId","counterAccountBankName","counterAccountName","counterAccountNumber","virtualAccountName","virtualAccountNumber")) data.put(field,"");
        // Official example shape; known answer independently computed with the synthetic stub key.
        assertThat(new CryptoProviderImpl().createSignatureFromObj(data,KEY)).isEqualTo("fde30be041b96b00565d57ff960e332910c13871e988a5a465f12045148753c6");
    }
    @Test void configIsDisabledByDefaultAndRejectsMockProductionOrIncompleteLive() throws Exception {
        var config=new PaymentConfiguration();var method=PaymentConfiguration.class.getDeclaredMethod("paymentProvider",org.springframework.core.env.Environment.class,tools.jackson.databind.ObjectMapper.class);method.setAccessible(true);
        assertThat(((PaymentProvider)method.invoke(config,new MockEnvironment(),mapper)).name()).isEqualTo("DISABLED");
        var env=new MockEnvironment().withProperty("clinic.payment.provider","MOCK");env.setActiveProfiles("prod");
        assertThatThrownBy(()->method.invoke(config,env,mapper)).hasCauseInstanceOf(IllegalStateException.class);
        env.setProperty("clinic.payment.provider","PAYOS");assertThatThrownBy(()->method.invoke(config,env,mapper)).hasCauseInstanceOf(IllegalStateException.class);
    }
}
